import { and, eq, gte, inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { retentionClients, retentionClientSourceIds, retentionCheckinCycles, retentionSourceEvents, retentionEvidence, retentionSettings, retentionSourceHealth, retentionSyncRuns } from "../../drizzle/schema";
import { getDb } from "../db";
import { readGhlSurveyCompletions, type GhlSurveySubmission } from "../integrations/ghlSurveys";
import { buildExpectedCycles, type ExpectedCheckinCycle } from "./checkinPlanner";
import { ingestGhlEvent, reassessClientCase, setSourceHealth, syncGhlReadOnly, type GhlEventInput } from "./service";
import { VERIFIED_CHECKIN_TIME_ZONE, verifiedCheckinMonitorReady } from "./sourceSetup";

export const MONITOR_SOURCE = "checkin_monitor";
export const SURVEY_SOURCE = "ghl_surveys";
export const MONITOR_CONFIG_KEY = "verified_checkin_monitor";
const DAY = 86_400_000;
const FRESH_ROSTER_MS = 3 * 60 * 60 * 1000;
const SOURCE_SETTLING_MS = 30 * 60 * 1000;

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Config = { active: boolean; timeZone: string; verifiedAt: string; weekly: boolean; biweekly: boolean };
type Snapshot = { rosterImportedAt?: string; verifiedCadenceMembership?: string[]; sourceDateFields?: { clientStart?: string | null; firstWeeklyCheckin?: string | null; firstBiweeklyCheckin?: string | null }; sourceCalendarAnchors?: { firstWeekly?: string | null; firstBiweekly?: string | null }; setupIssueCodes?: string[] };
export type MonitorResult = { status: "healthy" | "awaiting_setup" | "error"; submissionsRead: number; newSubmissions: number; cyclesConsidered: number; completed: number; missed: number; setupReview: number; message: string };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function dateOnly(value: Date): string { return value.toISOString().slice(0, 10); }
async function setting(db: Database, key: string): Promise<unknown> {
  return (await db.select().from(retentionSettings).where(eq(retentionSettings.key, key)).limit(1))[0]?.value;
}

export async function refreshGhlRosterIfNeeded() {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const health = (await db.select().from(retentionSourceHealth).where(eq(retentionSourceHealth.source, "ghl_roster")).limit(1))[0];
  if (health?.status === "healthy" && health.lastSuccessAt && Date.now() - health.lastSuccessAt.getTime() < 60 * 60 * 1000) {
    return { status: "healthy" as const, skippedFresh: true, message: "The latest complete current-client roster is still fresh; no redundant source import was performed." };
  }
  return syncGhlReadOnly();
}

/** Administrative setup after the exact workflow/account settings were read, never inferred from the host. */
export async function configureVerifiedCheckinMonitor(): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const now = new Date().toISOString();
  const config: Config = { active: true, timeZone: VERIFIED_CHECKIN_TIME_ZONE, verifiedAt: now, weekly: true, biweekly: true };
  await db.insert(retentionSettings).values({ key: MONITOR_CONFIG_KEY, value: config }).onDuplicateKeyUpdate({ set: { value: config } });
  // Insert-only: enabling a new callback or restarting a process never rewrites historical coverage.
  await db.insert(retentionSettings).values({ key: "monitoring_started_at", value: { at: now } }).onDuplicateKeyUpdate({ set: { key: "monitoring_started_at" } });
  await setSourceHealth(db, MONITOR_SOURCE, "configured", "Verified Wednesday 05:00–Thursday 00:00 account-timezone monitoring configured. Awaiting a complete source read; monthly/ambiguous schedules remain excluded.");
}

export function chooseSubmissionForCycle(cycle: ExpectedCheckinCycle, nextOpenedAt: string | null, submissions: GhlSurveySubmission[]): GhlSurveySubmission | null {
  const start = Date.parse(cycle.openedAt);
  const end = nextOpenedAt ? Date.parse(nextOpenedAt) : Number.POSITIVE_INFINITY;
  return submissions.filter(item => item.contactId === cycle.contactId && cycle.expectedSurveyIds.includes(item.surveyId) && Date.parse(item.createdAt) >= start && Date.parse(item.createdAt) < end).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0] ?? null;
}

function eventInput(client: typeof retentionClients.$inferSelect, contactId: string, cycle: ExpectedCheckinCycle, eventType: GhlEventInput["eventType"], occurredAt: string): GhlEventInput {
  return { source: "ghl", eventType, eventId: `poll:${eventType}:${contactId}:${cycle.localWednesday}`, locationId: "sTATGdVMRKSG0iclq2nb", contactId, clientName: client.displayName, clientEmail: client.email, coachId: client.coachId, cadence: cycle.cadence, eligibility: "active", cycleId: cycle.cycleId, openedAt: cycle.openedAt, dueAt: cycle.dueAt, occurredAt, surveyId: cycle.expectedSurveyIds[0] };
}

/** Actual metadata is recorded even when cadence history is insufficient to assign an expected cycle. */
async function persistSubmission(db: Database, submission: GhlSurveySubmission, clientId: string): Promise<boolean> {
  const externalId = `ghl-survey:${submission.id}`;
  try {
    return await db.transaction(async tx => {
      const exists = await tx.select({ id: retentionSourceEvents.id }).from(retentionSourceEvents).where(eq(retentionSourceEvents.eventId, externalId)).limit(1);
      if (exists.length) return false;
      const eventId = randomUUID();
      await tx.insert(retentionSourceEvents).values({ id: eventId, source: SURVEY_SOURCE, eventId: externalId, eventKind: "survey_submitted", semanticKey: submission.id, clientId, cycleId: null, occurredAt: new Date(submission.createdAt), payload: submission });
      await tx.insert(retentionEvidence).values({ id: randomUUID(), clientId, caseId: null, sourceEventId: eventId, at: new Date(submission.createdAt), type: "actual check-in submission", summary: "A check-in survey was submitted at this source-recorded time. This fact alone does not establish a scheduled-cycle outcome.", source: "GHL survey submission", confirmed: false });
      await reassessClientCase(tx, clientId, { sourceEventId: eventId });
      return true;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") return false;
    throw error;
  }
}

export async function runCheckinMonitor(): Promise<MonitorResult> {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const empty = { submissionsRead: 0, newSubmissions: 0, cyclesConsidered: 0, completed: 0, missed: 0, setupReview: 0 };
  if (!verifiedCheckinMonitorReady(await setting(db, MONITOR_CONFIG_KEY), await setting(db, "monitoring_started_at"))) {
    // Insert-only baseline: a later run must not move monitoring_started_at.
    await configureVerifiedCheckinMonitor();
  }
  const configValue = record(await setting(db, MONITOR_CONFIG_KEY));
  const baselineValue = record(await setting(db, "monitoring_started_at"));
  if (!verifiedCheckinMonitorReady(configValue, baselineValue) || !configValue || !baselineValue) {
    const message = "Verified calendar settings and monitoring baseline are not enabled.";
    await setSourceHealth(db, MONITOR_SOURCE, "awaiting_setup", message, { lastError: null });
    return { ...empty, status: "awaiting_setup", message };
  }
  const config = configValue as unknown as Config;
  const baseline = new Date(String(baselineValue.at));
  const now = new Date();
  const runId = randomUUID();
  let surveyAttempted = false;
  await db.insert(retentionSyncRuns).values({ id: runId, source: MONITOR_SOURCE, runKind: "read_only_survey_cycle_monitor", status: "started", startedAt: now, recordsRead: 0 });
  try {
    const refreshed = await refreshGhlRosterIfNeeded();
    if (refreshed.status !== "healthy") throw new Error("A recent complete GHL roster read is required; no missed outcomes were inferred.");
    const rosterHealth = (await db.select().from(retentionSourceHealth).where(eq(retentionSourceHealth.source, "ghl_roster")).limit(1))[0];
    if (!rosterHealth?.lastSuccessAt || rosterHealth.status !== "healthy" || now.getTime() - rosterHealth.lastSuccessAt.getTime() > FRESH_ROSTER_MS) throw new Error("A recent complete GHL roster read is required; no missed outcomes were inferred.");
    const rows = await db.select({ client: retentionClients, contactId: retentionClientSourceIds.externalId }).from(retentionClients).innerJoin(retentionClientSourceIds, and(eq(retentionClientSourceIds.clientId, retentionClients.id), eq(retentionClientSourceIds.source, "ghl")));
    const byContact = new Map(rows.map(row => [row.contactId, row.client]));
    // The roster transaction commits all snapshots atomically. JSON preserves the
    // exact batch instant; SQL TIMESTAMP(0) may round it and cannot serve as a batch ID.
    const latestRosterImport = Math.max(0, ...rows.map(row => {
      const snapshot = record(row.client.sourceSnapshot) as Snapshot | null;
      const at = snapshot?.rosterImportedAt ? Date.parse(snapshot.rosterImportedAt) : NaN;
      return Number.isFinite(at) ? at : 0;
    }));
    const plans: Array<{ client: typeof retentionClients.$inferSelect; cycle: ExpectedCheckinCycle }> = [];
    let setupReview = 0;
    for (const { client, contactId } of rows) {
      if (client.eligibility !== "active") continue;
      const snapshot = (record(client.sourceSnapshot) ?? {}) as Snapshot;
      const importedAt = snapshot.rosterImportedAt ? Date.parse(snapshot.rosterImportedAt) : NaN;
      const verified = snapshot.verifiedCadenceMembership;
      const fieldIssues = snapshot.setupIssueCodes ?? [];
      const inLatestRoster = Number.isFinite(importedAt) && importedAt === latestRosterImport;
      if (!inLatestRoster || now.getTime() - importedAt > FRESH_ROSTER_MS || verified?.length !== 1 || verified[0] !== client.cadence || fieldIssues.includes("ambiguous_first_weekly_checkin_anchor") || fieldIssues.includes("ambiguous_first_biweekly_checkin_anchor")) { setupReview++; continue; }
      if (client.cadence === "weekly" && !config.weekly || client.cadence === "biweekly" && !config.biweekly) { setupReview++; continue; }
      const dates = snapshot.sourceDateFields;
      const anchor = client.cadence === "biweekly" ? snapshot.sourceCalendarAnchors?.firstBiweekly ?? dates?.firstBiweeklyCheckin : snapshot.sourceCalendarAnchors?.firstWeekly ?? dates?.firstWeeklyCheckin;
      const result = buildExpectedCycles({ contactId, cadence: client.cadence, eligibility: client.eligibility, timeZone: config.timeZone, monitoringStartedAt: baseline, firstCheckinDate: anchor, startDate: dates?.clientStart ?? client.startDate, now });
      if (result.issue) { setupReview++; continue; }
      for (const cycle of result.cycles) plans.push({ client, cycle });
    }
    // Re-read an overlapping window. Expand it when an unresolved planned cycle needs older coverage.
    let earliest = now.getTime() - 2 * DAY;
    for (const { cycle } of plans) earliest = Math.min(earliest, Date.parse(cycle.openedAt));
    const window = { startAt: dateOnly(new Date(earliest - DAY)), endAt: dateOnly(new Date(now.getTime() + DAY)) };
    surveyAttempted = true;
    const read = await readGhlSurveyCompletions(window);
    if (!read.coverageComplete) throw new Error("Survey coverage is incomplete; no missed outcomes were inferred.");
    const relevant = read.submissions.filter(item => byContact.has(item.contactId) && Date.parse(item.createdAt) <= now.getTime());
    const existingIds = relevant.length ? await db.select({ eventId: retentionSourceEvents.eventId }).from(retentionSourceEvents).where(inArray(retentionSourceEvents.eventId, relevant.map(item => `ghl-survey:${item.id}`))) : [];
    const knownIds = new Set(existingIds.map(item => item.eventId));
    let newSubmissions = 0;
    for (const item of relevant) if (!knownIds.has(`ghl-survey:${item.id}`)) {
      if (await persistSubmission(db, item, byContact.get(item.contactId)!.id)) newSubmissions++;
    }
    const currentCycles = rows.length ? await db.select().from(retentionCheckinCycles).where(and(inArray(retentionCheckinCycles.clientId, rows.map(row => row.client.id)), gte(retentionCheckinCycles.openedAt, baseline))) : [];
    let completed = 0;
    let missed = 0;
    for (const { client, cycle } of plans) {
      const existing = currentCycles.find(item => item.clientId === client.id && item.sourceCycleId === cycle.cycleId);
      const input = eventInput(client, cycle.contactId, cycle, "cycle_opened", now.toISOString());
      if (!existing) await ingestGhlEvent(input);
      const next = plans.filter(item => item.client.id === client.id && Date.parse(item.cycle.openedAt) > Date.parse(cycle.openedAt)).sort((a, b) => Date.parse(a.cycle.openedAt) - Date.parse(b.cycle.openedAt))[0]?.cycle.openedAt ?? null;
      const submission = chooseSubmissionForCycle(cycle, next, relevant);
      if (submission && existing?.status !== "completed" && existing?.status !== "late") {
        const completion = { ...eventInput(client, cycle.contactId, cycle, "checkin_completed", submission.createdAt), eventId: `poll:completed:${submission.id}`, submittedAt: submission.createdAt, submissionTimestampKnown: true, surveyId: submission.surveyId };
        const outcome = await ingestGhlEvent(completion);
        if (!outcome.duplicate) completed++;
      } else if (!submission && (!existing || existing.status === "scheduled") && Date.parse(cycle.dueAt) + SOURCE_SETTLING_MS <= now.getTime()) {
        const outcome = await ingestGhlEvent(eventInput(client, cycle.contactId, cycle, "checkin_missed", now.toISOString()));
        if (!outcome.duplicate) missed++;
      }
    }
    const message = `Complete read-only survey coverage verified. ${relevant.length} recorded submissions in the covered window; ${plans.length} baseline-safe cycles considered. ${setupReview} active records need schedule review; monthly or ambiguous schedules do not produce misses. Polling does not send or change client reminders.`;
    await setSourceHealth(db, SURVEY_SOURCE, "healthy", "Actual submission IDs and timestamps are read from the three approved surveys. Free-form answers and conversations are not retained.", { lastSuccessAt: new Date(), lastError: null });
    await setSourceHealth(db, MONITOR_SOURCE, "healthy", message, { lastSuccessAt: new Date(), lastError: null });
    await db.update(retentionSyncRuns).set({ status: "succeeded", finishedAt: new Date(), recordsRead: relevant.length, safeDetail: message }).where(eq(retentionSyncRuns.id, runId));
    return { status: "healthy", submissionsRead: relevant.length, newSubmissions, cyclesConsidered: plans.length, completed, missed, setupReview, message };
  } catch (error) {
    const message = safeMonitorFailure(error);
    await setSourceHealth(db, MONITOR_SOURCE, "error", message, { lastError: message });
    if (surveyAttempted) {
      await setSourceHealth(db, SURVEY_SOURCE, "error", "The approved survey read did not complete. No missed check-in was inferred.", { lastError: message });
    }
    await db.update(retentionSyncRuns).set({ status: "failed", finishedAt: new Date(), safeDetail: message }).where(eq(retentionSyncRuns.id, runId));
    return { ...empty, status: "error", message };
  }
}

const ROSTER_REQUIRED = "A recent complete GHL roster read is required; no missed outcomes were inferred.";
const COVERAGE_INCOMPLETE = "Survey coverage is incomplete; no missed outcomes were inferred.";

function safeMonitorFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message === ROSTER_REQUIRED || message === COVERAGE_INCOMPLETE) return message;
  return "Check-in processing stopped safely. Previously accepted, evidence-backed records are retained; a source outage is never itself a missed check-in. Review complete/fresh source coverage and retry.";
}
