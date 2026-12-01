import type { Express, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { APPROVED_SURVEYS } from "@shared/retention";
import {
  retentionClientSourceIds,
  retentionClients,
  retentionScheduleTasks,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { GHL_EVENTS_SOURCE } from "../integrations/ghl";
import { sdk, type AuthenticatedUser } from "../_core/sdk";
import { cronRequestAuthorized, runScheduledJob } from "../_core/scheduler";
import { requireHeadCoach } from "./access";
import { authenticateWebhookAuthorization } from "./webhookKeys";
import { ingestGhlEvent, recordSourceIssue, runBoundedReassessment, SourceDataError } from "./service";
import { safeErrorDetail } from "./security";
import { eventChronologyIssue, surveyFamilyIssue } from "./eventValidation";
import { runCheckinMonitor, refreshGhlRosterIfNeeded } from "./monitor";
import { runIncrementalCheckinInsights } from "./checkinInsights";
import { generateProgramSupportCommunicationReport } from "./supportCommunicationReport";
import { syncTrainerizeReadOnly } from "../integrations/trainerize";
import { processTrainerizeMessageQueue } from "./trainerizeMessages";

const LOCATION_ID = "sTATGdVMRKSG0iclq2nb" as const;
const limited = (max: number) => z.string().trim().min(1).max(max);
const optionalLimited = (max: number) => limited(max).nullable().optional();
const isoDateTime = z.string().datetime({ offset: true });

const ghlEventSchema = z.object({
  source: z.literal("ghl"),
  eventType: z.enum(["client_updated", "cycle_opened", "checkin_completed", "checkin_missed"]),
  eventId: optionalLimited(191),
  locationId: z.literal(LOCATION_ID),
  contactId: limited(191),
  clientName: optionalLimited(320),
  clientEmail: z.string().email().max(320).nullable().optional(),
  coachId: optionalLimited(128),
  coachName: optionalLimited(160),
  cadence: z.enum(["weekly", "biweekly", "monthly"]).optional(),
  eligibility: z.enum(["active", "paused", "cancelled", "completed", "unknown"]).optional(),
  surveyId: optionalLimited(64),
  cycleId: optionalLimited(191),
  dueAt: isoDateTime.nullable().optional(),
  openedAt: isoDateTime.nullable().optional(),
  submittedAt: isoDateTime.nullable().optional(),
  submissionTimestampKnown: z.boolean().optional(),
  observation: z.enum(["workflow_outcome", "tag_presence"]).optional(),
  occurredAt: isoDateTime,
}).strict();

/**
 * A GHL reminder branch only supplies the immutable check-in outcome. Client
 * eligibility, cadence and source owner are resolved from the current imported
 * roster so an outbound webhook cannot reassign or reactivate a client.
 */
const ghlBranchMissedSchema = z.object({
  eventId: optionalLimited(191),
  contactId: limited(191),
  cadence: z.enum(["weekly", "biweekly", "monthly"]).optional(),
  surveyId: optionalLimited(64),
  cycleId: limited(191),
  openedAt: isoDateTime,
  dueAt: isoDateTime,
  occurredAt: isoDateTime,
}).strict();

type GhlBranchRosterClient = Pick<
  typeof retentionClients.$inferSelect,
  "displayName" | "email" | "coachId" | "cadence" | "eligibility"
>;

function isVerifiedRosterCadence(
  cadence: GhlBranchRosterClient["cadence"]
): cadence is "weekly" | "biweekly" | "monthly" {
  return cadence === "weekly" || cadence === "biweekly" || cadence === "monthly";
}

/**
 * Reminder-branch metadata is shared between workflows and therefore cannot
 * establish client cadence or survey evidence. The current roster is the sole
 * source for client state; a workflow outcome only establishes that this due
 * check-in was missed.
 */
function branchMissedEventFromRoster(
  payload: z.infer<typeof ghlBranchMissedSchema>,
  client: GhlBranchRosterClient
): z.infer<typeof ghlEventSchema> {
  if (client.eligibility !== "active") {
    throw new SourceDataError(
      "A GHL reminder-branch event requires an active current roster client."
    );
  }
  if (!isVerifiedRosterCadence(client.cadence)) {
    throw new SourceDataError(
      "A GHL reminder-branch event requires a verified current roster cadence."
    );
  }
  return {
    source: "ghl",
    eventType: "checkin_missed",
    eventId: payload.eventId,
    locationId: LOCATION_ID,
    contactId: payload.contactId,
    clientName: client.displayName,
    clientEmail: client.email,
    coachId: client.coachId,
    cadence: client.cadence,
    eligibility: client.eligibility,
    // A shared reminder branch is not evidence of a particular survey form.
    surveyId: null,
    cycleId: payload.cycleId,
    openedAt: payload.openedAt,
    dueAt: payload.dueAt,
    observation: "workflow_outcome",
    occurredAt: payload.occurredAt,
  };
}

function validateGhlPayload(payload: z.infer<typeof ghlEventSchema>): void {
  if (!payload.cadence || !payload.eligibility || !payload.coachId) {
    throw new SourceDataError("Source payload requires cadence, eligibility, and mapped coachId.");
  }
  const chronologyIssue = eventChronologyIssue(payload);
  if (chronologyIssue) throw new SourceDataError(chronologyIssue);
  if (payload.eventType === "cycle_opened" && !payload.dueAt) {
    throw new SourceDataError("cycle_opened requires the actual dueAt from the verified schedule.");
  }
  if (payload.eventType === "checkin_completed" || payload.eventType === "checkin_missed") {
    if (!payload.cycleId && !payload.dueAt) {
      throw new SourceDataError("Result events require a reliable cycleId or actual dueAt.");
    }
    const workflowOutcomeMiss =
      payload.eventType === "checkin_missed" &&
      payload.observation === "workflow_outcome";
    if (!workflowOutcomeMiss) {
      if (!payload.surveyId || !(payload.surveyId in APPROVED_SURVEYS)) {
        throw new SourceDataError("Result events require an approved mapped survey ID.");
      }
      const mappingIssue = surveyFamilyIssue(payload.cadence, payload.surveyId);
      if (mappingIssue) throw new SourceDataError(mappingIssue);
    }
  }
  if (payload.eventType === "checkin_completed") {
    const tagOnly = payload.observation === "tag_presence" && payload.submissionTimestampKnown === false;
    if (!payload.submittedAt && !tagOnly) {
      throw new SourceDataError("Completed events require the actual submittedAt, or an explicit tag_presence timestamp-unknown record.");
    }
  }
}

function sendWebhookFailure(res: Response, status: number, code: string) {
  res.status(status).json({ accepted: false, code });
}

type ProgramSupportCommunicationReportDependencies = {
  authenticateRequest: (req: Request) => Promise<AuthenticatedUser>;
  requireHeadCoach: (user: AuthenticatedUser) => Promise<unknown>;
  generateReport: () => Promise<string>;
};

const defaultProgramSupportCommunicationReportDependencies: ProgramSupportCommunicationReportDependencies = {
  authenticateRequest: req => sdk.authenticateRequest(req),
  requireHeadCoach,
  generateReport: generateProgramSupportCommunicationReport,
};

function sendProgramSupportCommunicationReportFailure(res: Response, status: number): void {
  // Do not disclose whether protected report data, a particular client, or an
  // exact response exists to an unauthenticated or unauthorized caller.
  res.status(status).type("text/plain").send("Report unavailable.");
}

/**
 * The role gate intentionally completes before the generator can acquire a
 * database handle. This route is the only canonical report delivery path.
 */
export async function programSupportCommunicationReport(
  req: Request,
  res: Response,
  dependencies: ProgramSupportCommunicationReportDependencies = defaultProgramSupportCommunicationReportDependencies
): Promise<void> {
  let user: AuthenticatedUser;
  try {
    user = await dependencies.authenticateRequest(req);
  } catch {
    return sendProgramSupportCommunicationReportFailure(res, 401);
  }

  try {
    await dependencies.requireHeadCoach(user);
  } catch {
    return sendProgramSupportCommunicationReportFailure(res, 403);
  }

  try {
    const markdown = await dependencies.generateReport();
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Content-Disposition", "inline");
    // Retain the global API middleware's policy and state the protected route's
    // no-store policy explicitly for direct endpoint use as well.
    res.setHeader("Cache-Control", "private, no-store");
    res.status(200).send(markdown);
  } catch {
    return sendProgramSupportCommunicationReportFailure(res, 500);
  }
}

export function hasRegisteredScheduledIdentity(
  identity: { isCron?: boolean; taskUid?: string | null },
  task: { taskUid: string; active: boolean; kind: string } | undefined,
  expectedKind = "retention_reassessment"
): boolean {
  return Boolean(identity.isCron && identity.taskUid && task?.active && task.kind === expectedKind && task.taskUid === identity.taskUid);
}

async function ghlWebhook(req: Request, res: Response): Promise<void> {
  try {
    const authorization = await authenticateWebhookAuthorization(req.header("authorization"));
    if (!authorization.configured) return sendWebhookFailure(res, 503, "webhook_not_configured");
    if (!authorization.authenticated) return sendWebhookFailure(res, 401, "unauthorized");
    const parsed = ghlEventSchema.safeParse(req.body);
    if (!parsed.success) {
      await recordSourceIssue(GHL_EVENTS_SOURCE, "Authenticated GHL payload failed required contract validation.");
      return sendWebhookFailure(res, 422, "invalid_payload");
    }
    try {
      validateGhlPayload(parsed.data);
      const result = await ingestGhlEvent(parsed.data);
      res.status(200).json({ accepted: true, duplicate: result.duplicate });
    } catch (error) {
      const detail = safeErrorDetail(error, "Authenticated GHL event requires data-quality review.");
      await recordSourceIssue(GHL_EVENTS_SOURCE, detail);
      return sendWebhookFailure(res, error instanceof SourceDataError ? 422 : 500, error instanceof SourceDataError ? "data_quality_error" : "processing_error");
    }
  } catch {
    return sendWebhookFailure(res, 500, "receiver_unavailable");
  }
}

async function ghlBranchMissedWebhook(req: Request, res: Response): Promise<void> {
  try {
    const authorization = await authenticateWebhookAuthorization(req.header("authorization"));
    if (!authorization.configured) return sendWebhookFailure(res, 503, "webhook_not_configured");
    if (!authorization.authenticated) return sendWebhookFailure(res, 401, "unauthorized");
    const parsed = ghlBranchMissedSchema.safeParse(req.body);
    if (!parsed.success) return sendWebhookFailure(res, 422, "invalid_branch_payload");

    const db = await getDb();
    if (!db) return sendWebhookFailure(res, 503, "database_unavailable");
    const rosterClient = await db
      .select({
        displayName: retentionClients.displayName,
        email: retentionClients.email,
        coachId: retentionClients.coachId,
        cadence: retentionClients.cadence,
        eligibility: retentionClients.eligibility,
      })
      .from(retentionClientSourceIds)
      .innerJoin(
        retentionClients,
        eq(retentionClients.id, retentionClientSourceIds.clientId)
      )
      .where(
        and(
          eq(retentionClientSourceIds.source, GHL_EVENTS_SOURCE),
          eq(retentionClientSourceIds.externalId, parsed.data.contactId)
        )
      )
      .limit(1);
    const client = rosterClient[0];
    if (!client) {
      await recordSourceIssue(
        GHL_EVENTS_SOURCE,
        "A GHL reminder-branch event did not match a current imported roster client."
      );
      return sendWebhookFailure(res, 422, "unmatched_roster_client");
    }
    if (client.eligibility !== "active") {
      await recordSourceIssue(
        GHL_EVENTS_SOURCE,
        "A GHL reminder-branch event matched a non-active current roster client."
      );
      return sendWebhookFailure(res, 422, "ineligible_roster_client");
    }
    if (!isVerifiedRosterCadence(client.cadence)) {
      await recordSourceIssue(
        GHL_EVENTS_SOURCE,
        "A GHL reminder-branch event matched a roster client without a verified cadence."
      );
      return sendWebhookFailure(res, 422, "invalid_roster_cadence");
    }
    try {
      const event = branchMissedEventFromRoster(parsed.data, client);
      validateGhlPayload(event);
      const result = await ingestGhlEvent(event);
      res.status(200).json({ accepted: true, duplicate: result.duplicate });
    } catch (error) {
      const detail = safeErrorDetail(error, "Authenticated GHL reminder-branch event requires data-quality review.");
      await recordSourceIssue(GHL_EVENTS_SOURCE, detail);
      return sendWebhookFailure(res, error instanceof SourceDataError ? 422 : 500, error instanceof SourceDataError ? "data_quality_error" : "processing_error");
    }
  } catch {
    return sendWebhookFailure(res, 500, "receiver_unavailable");
  }
}

/** Verifies a configured sender credential without accepting or recording a client event. */
async function ghlWebhookVerify(req: Request, res: Response): Promise<void> {
  try {
    const authorization = await authenticateWebhookAuthorization(req.header("authorization"));
    if (!authorization.configured) return sendWebhookFailure(res, 503, "webhook_not_configured");
    if (!authorization.authenticated) return sendWebhookFailure(res, 401, "unauthorized");
    res.status(204).end();
  } catch {
    return sendWebhookFailure(res, 500, "receiver_unavailable");
  }
}

async function scheduledRetention(req: Request, res: Response, kind = "retention_reassessment", work: () => Promise<unknown> = () => runBoundedReassessment(100)): Promise<void> {
  if (cronRequestAuthorized(req)) {
    try {
      const jobName = kind === "ghl_roster_sync" ? "ghl-roster"
        : kind === "checkin_monitor" ? "checkins"
        : kind === "trainerize_activity_sync" ? "trainerize"
        : kind === "trainerize_message_processing" ? "trainerize-messages"
        : kind === "zoom_attendance_sync" ? "zoom"
        : "retention";
      const outcome = await runScheduledJob(jobName);
      res.setHeader("Cache-Control", "private, no-store");
      if (outcome.skipped) {
        res.status(200).json({ accepted: true, status: "skipped" });
        return;
      }
      const details = outcome.result && typeof outcome.result === "object" ? outcome.result as Record<string, unknown> : {};
      if (details.status === "error" || details.status === "awaiting_setup") return sendWebhookFailure(res, 503, "source_not_ready");
      res.status(200).json({ accepted: true, ...details, followUpProcessing: "in-app tasks only; no client messages" });
    } catch {
      return sendWebhookFailure(res, 503, "scheduled_processing_failed");
    }
    return;
  }
  try {
    const identity = await sdk.authenticateRequest(req);
    if (!identity.isCron || !identity.taskUid) {
      return sendWebhookFailure(res, 401, "invalid_schedule_identity");
    }
    const db = await getDb();
    if (!db) return sendWebhookFailure(res, 503, "database_unavailable");
    const task = await db
      .select()
      .from(retentionScheduleTasks)
      .where(and(eq(retentionScheduleTasks.taskUid, identity.taskUid), eq(retentionScheduleTasks.kind, kind), eq(retentionScheduleTasks.active, true)))
      .limit(1);
    if (!hasRegisteredScheduledIdentity(identity, task[0], kind)) return sendWebhookFailure(res, 403, "unregistered_schedule_task");
    try {
      const result = await work();
      const details = result && typeof result === "object" ? result as Record<string, unknown> : {};
      if (details.status === "error" || details.status === "awaiting_setup") return sendWebhookFailure(res, 503, "source_not_ready");
      await db.update(retentionScheduleTasks).set({ lastRunAt: new Date() }).where(eq(retentionScheduleTasks.id, task[0].id));
      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).json({ accepted: true, ...details, followUpProcessing: "in-app tasks only; no client messages" });
    } catch {
      return sendWebhookFailure(res, 503, "scheduled_processing_failed");
    }
  } catch {
    return sendWebhookFailure(res, 401, "invalid_schedule_identity");
  }
}

/**
 * The established monitor remains the sole owner of cycle, risk, reminder, and
 * retention outcomes. Insights run afterward as a separate bounded read-only
 * pipeline under the same durable scheduler authorization gate.
 */
export async function runScheduledCheckinWork(): Promise<unknown> {
  const monitor = await runCheckinMonitor();
  let insights: Awaited<ReturnType<typeof runIncrementalCheckinInsights>>;
  try {
    insights = await runIncrementalCheckinInsights();
  } catch {
    insights = {
      status: "error",
      submissionsRead: 0,
      analyzedSubmissions: 0,
      classifiedSubmissions: 0,
      pendingSubmissions: 0,
      deferredSubmissions: 0,
      themesStored: 0,
      message:
        "Check-in insight processing stopped safely. No client action was created.",
    };
  }
  return { ...monitor, insights };
}

/** Called during server boot; handlers never use request-body identity for scheduler authorization. */
export function registerRetentionRoutes(app: Express): void {
  app.post("/api/integrations/ghl/events", (req, res) => { void ghlWebhook(req, res); });
  app.post("/api/integrations/ghl/branch-missed", (req, res) => { void ghlBranchMissedWebhook(req, res); });
  app.post("/api/integrations/ghl/verify", (req, res) => { void ghlWebhookVerify(req, res); });
  app.get("/api/reports/program-support-communication.md", (req, res) => {
    void programSupportCommunicationReport(req, res);
  });
  app.post("/api/scheduled/retention", (req, res) => { void scheduledRetention(req, res); });
  app.post("/api/scheduled/ghl-roster", (req, res) => { void scheduledRetention(req, res, "ghl_roster_sync", refreshGhlRosterIfNeeded); });
  app.post("/api/scheduled/checkins", (req, res) => { void scheduledRetention(req, res, "checkin_monitor", runScheduledCheckinWork); });
  app.post("/api/scheduled/trainerize", (req, res) => { void scheduledRetention(req, res, "trainerize_activity_sync", syncTrainerizeReadOnly); });
  app.post("/api/scheduled/zoom", (req, res) => {
    void scheduledRetention(req, res, "zoom_attendance_sync", async () => {
      const { syncZoomAttendance } = await import("./zoomSync");
      return syncZoomAttendance();
    });
  });
  app.post("/api/scheduled/trainerize-messages", (req, res) => {
    void scheduledRetention(req, res, "trainerize_message_processing", async () => {
      const result = await processTrainerizeMessageQueue();
      // An empty/unconfigured queue is a successful idle callback, not proof of
      // Trainerize registration. Keep the business status separate from HTTP.
      return { ...result, messageState: result.status, status: result.status === "error" ? "error" : "healthy" };
    });
  });
}

export {
  branchMissedEventFromRoster,
  ghlBranchMissedSchema,
  ghlEventSchema,
  validateGhlPayload,
};
export type { GhlBranchRosterClient };
