import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  or,
} from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { createHash, randomUUID } from "node:crypto";
import type {
  AccessInfo,
  Cadence,
  CaseDetail,
  CaseStatus,
  DashboardData,
  EvidenceItem,
  FollowUpTask,
  Intervention,
  ReportMetric,
  RetentionCase,
  SourceHealth,
} from "@shared/retention";
import {
  retentionActivityAggregates,
  retentionCases,
  retentionCheckinCycles,
  retentionClientSourceIds,
  retentionClients,
  retentionEvidence,
  retentionFollowUpTasks,
  retentionInterventions,
  retentionMemberships,
  retentionOutcomes,
  retentionSettings,
  retentionSourceEvents,
  retentionSourceHealth,
  retentionSourceOwnerMappings,
  retentionSyncRuns,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { ENV } from "../_core/env";
import {
  deriveSourceCoachId,
  GHL_EVENTS_SOURCE,
  GHL_ROSTER_SOURCE,
  HEAD_ONLY_UNASSIGNED_COACH_ID,
  isGhlRosterReadConfigured,
  readCurrentGhlRoster,
  type GhlRosterContact,
} from "../integrations/ghl";
import { safeErrorDetail } from "./security";
import {
  eventChronologyIssue,
  interchangeableSurveyFamily,
  surveyFamilyIssue,
} from "./eventValidation";
import type { LiveAccess } from "./access";
import {
  defaultCaseStatus,
  followUpDueAt,
  reconcileCycleOutcome,
  type FollowUpStage,
} from "./rules";
import {
  assessCurrentEpisode,
  clearEpisodeOverrides,
  effectiveFollowUpDue,
  fairCursorPage,
  hasManualFollowUpOverride,
  hasEpisodeStoppingIntervention,
  latestRecordedResolvedAt,
  materiallyHigherRisk,
  parseLifecycleOverride,
  type LifecycleOverride,
} from "./lifecycle";
import { buildRetentionReport } from "./reporting";
import { CLIENT_SCORE_CONFIG, zoomSyncEnabled } from "@shared/scoreConfig";
import { checkinSourceWhenUnstored, verifiedCheckinMonitorReady, zoomSourceWhenUnstored } from "./sourceSetup";
import {
  parseTrackerCoachBaseline,
  TRACKER_COACH_BASELINE_SETTINGS_KEY,
  type TrackerCoachBaselineEntry,
} from "./trackerBaseline";

const GHL_SOURCE = "ghl";
const STALE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
const ACTIVE_ELIGIBILITY = "active";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type QueryDb = Database | Transaction;
type CaseRow = typeof retentionCases.$inferSelect;
type ClientRow = typeof retentionClients.$inferSelect;
type EvidenceRow = typeof retentionEvidence.$inferSelect;
type CycleRow = typeof retentionCheckinCycles.$inferSelect;
type InterventionRow = typeof retentionInterventions.$inferSelect;
type OutcomeRow = typeof retentionOutcomes.$inferSelect;

const CASE_LIFECYCLE_SETTINGS_PREFIX = "retention_case_lifecycle:";
const REASSESSMENT_CURSOR_SETTINGS_KEY = "retention_reassessment_cursor_v1";

export class SourceDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceDataError";
  }
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function requireDb(db: Database | null): Database {
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Database is unavailable.",
    });
  return db;
}

function lifecycleSettingsKey(caseId: string): string {
  return `${CASE_LIFECYCLE_SETTINGS_PREFIX}${caseId}`;
}

async function readLifecycleOverride(
  db: QueryDb,
  caseId: string
): Promise<LifecycleOverride> {
  const key = lifecycleSettingsKey(caseId);
  const row = await db
    .select({ value: retentionSettings.value })
    .from(retentionSettings)
    .where(eq(retentionSettings.key, key))
    .limit(1);
  return parseLifecycleOverride(row[0]?.value);
}

async function writeLifecycleOverride(
  db: QueryDb,
  caseId: string,
  override: LifecycleOverride
): Promise<void> {
  const key = lifecycleSettingsKey(caseId);
  const existing = await db
    .select({ key: retentionSettings.key })
    .from(retentionSettings)
    .where(eq(retentionSettings.key, key))
    .limit(1);
  if (existing[0]) {
    await db
      .update(retentionSettings)
      .set({ value: override })
      .where(eq(retentionSettings.key, key));
    return;
  }
  try {
    await db.insert(retentionSettings).values({ key, value: override });
  } catch (error) {
    // The primary key makes parallel event/reassessment writes converge.
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
    await db
      .update(retentionSettings)
      .set({ value: override })
      .where(eq(retentionSettings.key, key));
  }
}

function manualFollowUpOverride(
  existing: LifecycleOverride,
  value: Date | null
): LifecycleOverride {
  return {
    ...existing,
    manualFollowUpDue: value?.toISOString() ?? null,
  };
}

function asDate(
  value: string | Date | null | undefined,
  field: string
): Date | null {
  if (value === null || value === undefined) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new SourceDataError(`${field} must be a valid ISO timestamp.`);
  return parsed;
}

function cycleKey(
  sourceCycleId: string | null | undefined,
  dueAt: Date | null
): string {
  if (sourceCycleId) return `source:${sourceCycleId}`;
  if (dueAt) return `due:${dueAt.toISOString()}`;
  throw new SourceDataError("A reliable cycleId or dueAt is required.");
}

/**
 * Cycle events retain their stable contact/cycle semantic identity. A profile
 * update, however, must not collapse every later owner/eligibility/cadence
 * correction into the first received update. When a source event ID is not
 * supplied, use a bounded canonical representation of the permitted profile
 * fields and source occurrence timestamp so an exact retry remains idempotent.
 */
export function ghlEventSemanticKey(
  input: GhlEventInput,
  dueAt: Date | null
): string {
  if (input.eventType !== "client_updated") {
    return `${input.contactId}:${input.cycleId ?? (dueAt ? dueAt.toISOString() : "profile")}`;
  }
  if (input.eventId) return `${input.contactId}:event:${input.eventId}`;
  const canonical = JSON.stringify({
    contactId: input.contactId,
    coachId: input.coachId ?? null,
    cadence: input.cadence ?? null,
    eligibility: input.eligibility ?? null,
    clientName: input.clientName?.trim() ?? null,
    clientEmail: input.clientEmail?.trim().toLowerCase() ?? null,
    occurredAt: input.occurredAt,
  });
  const fingerprint = createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `${input.contactId}:profile:${fingerprint}`;
}

function caseWhere(caseId: string, access: LiveAccess) {
  return access.role === "head_coach"
    ? eq(retentionCases.id, caseId)
    : and(
        eq(retentionCases.id, caseId),
        eq(retentionCases.coachId, access.coachId!)
      );
}

function activeCaseWhere(access: LiveAccess, requestedCoachId?: string) {
  if (access.role === "head_coach" && requestedCoachId)
    return eq(retentionCases.coachId, requestedCoachId);
  if (access.role === "coach")
    return eq(retentionCases.coachId, access.coachId!);
  return undefined;
}

async function assertKnownSourceCoach(
  db: QueryDb,
  coachId: string
): Promise<void> {
  if (coachId === HEAD_ONLY_UNASSIGNED_COACH_ID) return;
  const result = await db
    .select({ id: retentionSourceOwnerMappings.id })
    .from(retentionSourceOwnerMappings)
    .where(
      and(
        eq(retentionSourceOwnerMappings.source, GHL_SOURCE),
        eq(retentionSourceOwnerMappings.coachId, coachId),
        eq(retentionSourceOwnerMappings.active, true)
      )
    )
    .limit(1);
  if (!result[0])
    throw new SourceDataError(
      "The source coach ID is not a known active GHL source-owner mapping."
    );
}

export type GhlEventInput = {
  source: "ghl";
  eventType:
    | "client_updated"
    | "cycle_opened"
    | "checkin_completed"
    | "checkin_missed";
  eventId?: string | null;
  locationId: string;
  contactId: string;
  clientName?: string | null;
  clientEmail?: string | null;
  coachId?: string | null;
  coachName?: string | null;
  cadence?: "weekly" | "biweekly" | "monthly";
  eligibility?: "active" | "paused" | "cancelled" | "completed" | "unknown";
  surveyId?: string | null;
  cycleId?: string | null;
  dueAt?: string | null;
  openedAt?: string | null;
  submittedAt?: string | null;
  submissionTimestampKnown?: boolean;
  observation?: "workflow_outcome" | "tag_presence";
  occurredAt: string;
};

async function findClientByGhlContact(
  db: QueryDb,
  contactId: string
): Promise<ClientRow | undefined> {
  const sourceId = await db
    .select({ clientId: retentionClientSourceIds.clientId })
    .from(retentionClientSourceIds)
    .where(
      and(
        eq(retentionClientSourceIds.source, GHL_SOURCE),
        eq(retentionClientSourceIds.externalId, contactId)
      )
    )
    .limit(1);
  if (!sourceId[0]) return undefined;
  const client = await db
    .select()
    .from(retentionClients)
    .where(eq(retentionClients.id, sourceId[0].clientId))
    .limit(1);
  return client[0];
}

async function upsertSourceClient(
  db: QueryDb,
  input: GhlEventInput
): Promise<ClientRow> {
  if (!input.coachId)
    throw new SourceDataError(
      "A mapped coachId is required for a live client event."
    );
  if (!input.cadence)
    throw new SourceDataError(
      "A verified cadence is required for a live client event."
    );
  if (!input.eligibility)
    throw new SourceDataError(
      "An explicit client eligibility state is required for a live client event."
    );
  await assertKnownSourceCoach(db, input.coachId);

  const existing = await findClientByGhlContact(db, input.contactId);
  const now = new Date();
  const previousSnapshot =
    existing?.sourceSnapshot &&
    typeof existing.sourceSnapshot === "object" &&
    !Array.isArray(existing.sourceSnapshot)
      ? (existing.sourceSnapshot as Record<string, unknown>)
      : {};
  const patch = {
    displayName:
      input.clientName?.trim() ||
      existing?.displayName ||
      "Unnamed source client",
    email:
      input.clientEmail === undefined
        ? (existing?.email ?? null)
        : input.clientEmail?.trim().toLowerCase() || null,
    coachId: input.coachId,
    cadence: input.cadence,
    eligibility: input.eligibility,
    sourceSnapshot: {
      ...previousSnapshot,
      source: GHL_SOURCE,
      coachName: input.coachName ?? null,
      updatedAt: now.toISOString(),
    },
  } as const;

  if (existing) {
    await db
      .update(retentionClients)
      .set(patch)
      .where(eq(retentionClients.id, existing.id));
    const updated = await db
      .select()
      .from(retentionClients)
      .where(eq(retentionClients.id, existing.id))
      .limit(1);
    return updated[0]!;
  }

  const id = randomUUID();
  await db.insert(retentionClients).values({ id, ...patch });
  await db.insert(retentionClientSourceIds).values({
    id: randomUUID(),
    clientId: id,
    source: GHL_SOURCE,
    externalId: input.contactId,
  });
  const created = await db
    .select()
    .from(retentionClients)
    .where(eq(retentionClients.id, id))
    .limit(1);
  return created[0]!;
}

function sourceOwnerLabelKey(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * GHL user IDs are case-sensitive, while the MySQL mapping key may not be.
 * Hashing the unmodified ID makes the persisted identity case-safe without
 * exposing the source identifier in the application database.
 */
export function stableGhlUserOwnerKey(sourceOwnerId: string): string {
  if (!sourceOwnerId) throw new SourceDataError("A GHL user ID is required.");
  return `ghl_user:${createHash("sha256")
    .update(sourceOwnerId, "utf8")
    .digest("hex")}`;
}

type GhlRosterCoachResolution = {
  coachId: string;
  origin: "ghl" | "client_tracker_baseline" | "missing";
  labelSource: "ghl" | "client_tracker_baseline" | null;
  sourceOwnerKey: string | null;
  setupIssueCodes: string[];
};

type RosterOwnerChoice =
  | {
      kind: "mapping";
      key: string;
      label: string;
      origin: "ghl" | "client_tracker_baseline";
      labelSource: "ghl" | "client_tracker_baseline";
    }
  | { kind: "head_only"; setupIssueCodes: string[] };

function uniqueIssueCodes(codes: Iterable<string>): string[] {
  return Array.from(new Set(Array.from(codes).filter(Boolean)));
}

/**
 * Contact Owner always wins. A present-but-unresolved standard owner never
 * falls through to a custom-field label or an older tracker baseline.
 */
export function rosterOwnerPrecedence(
  contact: Pick<
    GhlRosterContact,
    "sourceOwnerId" | "sourceOwnerKind" | "sourceOwnerLabel" | "issues"
  >,
  trackerFallback: TrackerCoachBaselineEntry | null
): RosterOwnerChoice {
  if (contact.sourceOwnerId) {
    const sourceOwnerLabel = contact.sourceOwnerLabel;
    const ownerIsReviewOnly =
      !sourceOwnerLabel ||
      contact.issues.includes("unresolved_source_owner") ||
      contact.issues.includes("inactive_source_owner") ||
      contact.issues.includes("inactive_or_deleted_source_owner");
    if (ownerIsReviewOnly) {
      return {
        kind: "head_only",
        setupIssueCodes: uniqueIssueCodes([
          ...contact.issues.filter(code =>
            [
              "unresolved_source_owner",
              "inactive_source_owner",
              "inactive_or_deleted_source_owner",
              "missing_source_owner_label",
            ].includes(code)
          ),
          !sourceOwnerLabel ? "missing_source_owner_label" : "",
        ]),
      };
    }
    return {
      kind: "mapping",
      key: stableGhlUserOwnerKey(contact.sourceOwnerId),
      label: sourceOwnerLabel,
      origin: "ghl",
      labelSource: "ghl",
    };
  }

  if (contact.sourceOwnerKind === "custom_field" && contact.sourceOwnerLabel) {
    return {
      kind: "mapping",
      key: sourceOwnerLabelKey(contact.sourceOwnerLabel),
      label: contact.sourceOwnerLabel,
      origin: "ghl",
      labelSource: "ghl",
    };
  }
  if (trackerFallback) {
    return {
      kind: "mapping",
      key: sourceOwnerLabelKey(trackerFallback.label),
      label: trackerFallback.label,
      origin: "client_tracker_baseline",
      labelSource: "client_tracker_baseline",
    };
  }
  return {
    kind: "head_only",
    setupIssueCodes: uniqueIssueCodes([
      ...contact.issues.filter(code => code === "missing_source_owner"),
      "missing_source_owner",
    ]),
  };
}

async function resolveGhlSourceOwner(
  db: QueryDb,
  contact: Pick<
    GhlRosterContact,
    "sourceOwnerId" | "sourceOwnerKind" | "sourceOwnerLabel" | "issues"
  >,
  trackerFallback: TrackerCoachBaselineEntry | null
): Promise<GhlRosterCoachResolution> {
  const resolution = rosterOwnerPrecedence(contact, trackerFallback);
  if (resolution.kind === "head_only") {
    return {
      coachId: HEAD_ONLY_UNASSIGNED_COACH_ID,
      origin: "missing",
      labelSource: null,
      sourceOwnerKey: null,
      setupIssueCodes: resolution.setupIssueCodes,
    };
  }

  const coachId = deriveSourceCoachId(resolution.key);
  const existing = await db
    .select()
    .from(retentionSourceOwnerMappings)
    .where(
      and(
        eq(retentionSourceOwnerMappings.source, GHL_SOURCE),
        eq(retentionSourceOwnerMappings.sourceOwnerKey, resolution.key)
      )
    )
    .limit(1);
  if (existing[0]) {
    if (!existing[0].active || existing[0].coachId !== coachId) {
      return {
        coachId: HEAD_ONLY_UNASSIGNED_COACH_ID,
        origin: "missing",
        labelSource: null,
        sourceOwnerKey: null,
        setupIssueCodes: ["inactive_source_owner_mapping"],
      };
    }
    // Names are display metadata only. The immutable standard-owner key above
    // ensures a directory rename never changes the mapped coach ID.
    if (existing[0].sourceOwnerLabel !== resolution.label) {
      await db
        .update(retentionSourceOwnerMappings)
        .set({ sourceOwnerLabel: resolution.label })
        .where(eq(retentionSourceOwnerMappings.id, existing[0].id));
    }
    return {
      coachId: existing[0].coachId,
      origin: resolution.origin,
      labelSource: resolution.labelSource,
      sourceOwnerKey: resolution.key,
      setupIssueCodes: [],
    };
  }
  try {
    await db.insert(retentionSourceOwnerMappings).values({
      id: randomUUID(),
      source: GHL_SOURCE,
      sourceOwnerKey: resolution.key,
      sourceOwnerLabel: resolution.label,
      coachId,
      active: true,
    });
    return {
      coachId,
      origin: resolution.origin,
      labelSource: resolution.labelSource,
      sourceOwnerKey: resolution.key,
      setupIssueCodes: [],
    };
  } catch (error) {
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
    const concurrent = await db
      .select()
      .from(retentionSourceOwnerMappings)
      .where(
        and(
          eq(retentionSourceOwnerMappings.source, GHL_SOURCE),
          eq(retentionSourceOwnerMappings.sourceOwnerKey, resolution.key)
        )
      )
      .limit(1);
    if (!concurrent[0]?.active || concurrent[0].coachId !== coachId) {
      return {
        coachId: HEAD_ONLY_UNASSIGNED_COACH_ID,
        origin: "missing",
        labelSource: null,
        sourceOwnerKey: null,
        setupIssueCodes: ["inconsistent_source_owner_mapping"],
      };
    }
    return {
      coachId: concurrent[0].coachId,
      origin: resolution.origin,
      labelSource: resolution.labelSource,
      sourceOwnerKey: resolution.key,
      setupIssueCodes: [],
    };
  }
}

async function upsertGhlRosterClient(
  db: QueryDb,
  contact: GhlRosterContact,
  coach: GhlRosterCoachResolution,
  importedAt: Date
): Promise<ClientRow> {
  const existing = await findClientByGhlContact(db, contact.contactId);
  const previousSnapshot = sourceSnapshotObject(existing?.sourceSnapshot);
  const setupIssueCodes = uniqueIssueCodes([
    ...contact.issues,
    ...coach.setupIssueCodes,
  ]);
  const patch = {
    displayName: contact.displayName,
    email: contact.email,
    coachId: coach.coachId,
    cadence: contact.cadence,
    eligibility: contact.eligibility,
    startDate: contact.startDate,
    endDate: contact.endDate,
    sourceSnapshot: {
      ...previousSnapshot,
      source: GHL_SOURCE,
      rosterImportedAt: importedAt.toISOString(),
      rosterPresent: true,
      absenceObservedAt: null,
      sourceOwnerId: contact.sourceOwnerId,
      sourceOwnerKind: contact.sourceOwnerKind,
      sourceOwnerLabel: contact.sourceOwnerLabel,
      sourceOwnerMappingKey: coach.sourceOwnerKey,
      coachOrigin: {
        origin: coach.origin,
        labelSource: coach.labelSource,
        asOf: importedAt.toISOString(),
      },
      verifiedCadenceMembership: contact.activeWorkflowCadences,
      sourceDateFields: contact.sourceDateValues,
      sourceCalendarAnchors: {
        firstWeekly: contact.firstWeeklyCheckinDate?.toISOString().slice(0, 10) ?? null,
        firstBiweekly: contact.firstBiweeklyCheckinDate?.toISOString().slice(0, 10) ?? null,
      },
      setupIssueCodes,
      baselineOnly: true,
    },
  } as const;
  if (existing) {
    await db
      .update(retentionClients)
      .set(patch)
      .where(eq(retentionClients.id, existing.id));
    const updated = (
      await db
        .select()
        .from(retentionClients)
        .where(eq(retentionClients.id, existing.id))
        .limit(1)
    )[0]!;
    await propagateRosterClientAssignment(db, updated);
    if (!isEligibleForActiveRetentionWork(updated))
      await cancelOpenTasksForClient(db, updated.id);
    return updated;
  }
  const id = randomUUID();
  await db.insert(retentionClients).values({ id, ...patch });
  await db.insert(retentionClientSourceIds).values({
    id: randomUUID(),
    clientId: id,
    source: GHL_SOURCE,
    externalId: contact.contactId,
  });
  const created = (
    await db
      .select()
      .from(retentionClients)
      .where(eq(retentionClients.id, id))
      .limit(1)
  )[0]!;
  await propagateRosterClientAssignment(db, created);
  if (!isEligibleForActiveRetentionWork(created))
    await cancelOpenTasksForClient(db, created.id);
  return created;
}

function sourceSnapshotObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function rosterPresence(sourceSnapshot: unknown): boolean | null {
  const snapshot = sourceSnapshotObject(sourceSnapshot);
  if (snapshot.source !== GHL_SOURCE) return null;
  return typeof snapshot.rosterPresent === "boolean"
    ? snapshot.rosterPresent
    : null;
}

/** A roster-absent record is uncertain, never an inferred cancellation. */
export function eligibilityAfterRosterAbsence(
  eligibility: ClientRow["eligibility"]
): ClientRow["eligibility"] {
  return ["paused", "cancelled", "completed"].includes(eligibility)
    ? eligibility
    : "unknown";
}

/** Active work requires both an active CRM state and no confirmed roster absence. */
export function isEligibleForActiveRetentionWork(
  client: Pick<ClientRow, "eligibility" | "sourceSnapshot">
): boolean {
  return (
    client.eligibility === ACTIVE_ELIGIBILITY &&
    rosterPresence(client.sourceSnapshot) !== false
  );
}

/**
 * Current worklists retain present setup-review records, but no roster absence
 * or non-active CRM status can appear as an actionable retention work item.
 */
export function isVisibleCurrentWorklistClient(
  client: Pick<ClientRow, "eligibility" | "sourceSnapshot">
): boolean {
  const present = rosterPresence(client.sourceSnapshot);
  if (present === false) return false;
  if (["paused", "cancelled", "completed"].includes(client.eligibility))
    return false;
  if (client.eligibility === "unknown") return present === true;
  return client.eligibility === ACTIVE_ELIGIBILITY;
}

async function propagateRosterClientAssignment(
  db: QueryDb,
  client: ClientRow
): Promise<void> {
  const cases = await db
    .select({ id: retentionCases.id })
    .from(retentionCases)
    .where(eq(retentionCases.clientId, client.id));
  if (!cases.length) return;
  const caseIds = cases.map(item => item.id);
  await db
    .update(retentionCases)
    .set({
      coachId: client.coachId,
      startDate: client.startDate,
      endDate: client.endDate,
      cadence: client.cadence,
    })
    .where(inArray(retentionCases.id, caseIds));

  // The current schema scopes tasks through their case. If a future schema
  // denormalizes a task coachId, carry the authoritative roster assignment to
  // outstanding work without changing today's schema or task timing.
  const taskCoachColumn = (
    retentionFollowUpTasks as unknown as { coachId?: unknown }
  ).coachId;
  if (taskCoachColumn) {
    await db
      .update(retentionFollowUpTasks)
      .set({ coachId: client.coachId } as never)
      .where(
        and(
          inArray(retentionFollowUpTasks.caseId, caseIds),
          eq(retentionFollowUpTasks.state, "open")
        )
      );
  }
}

async function cancelOpenTasksForClient(
  db: QueryDb,
  clientId: string
): Promise<void> {
  const cases = await db
    .select({ id: retentionCases.id })
    .from(retentionCases)
    .where(eq(retentionCases.clientId, clientId));
  for (const caseRow of cases) await cancelOpenTasks(db, caseRow.id);
}

/**
 * A complete roster establishes presence. Contacts missing from that completed
 * read remain historical records, but become unknown and have no open work.
 */
async function reconcileAbsentGhlRosterClients(
  db: QueryDb,
  rosterContactIds: ReadonlySet<string>,
  observedAt: Date
): Promise<void> {
  const linked = await db
    .select({
      clientId: retentionClients.id,
      eligibility: retentionClients.eligibility,
      sourceSnapshot: retentionClients.sourceSnapshot,
      contactId: retentionClientSourceIds.externalId,
    })
    .from(retentionClientSourceIds)
    .innerJoin(
      retentionClients,
      eq(retentionClientSourceIds.clientId, retentionClients.id)
    )
    .where(eq(retentionClientSourceIds.source, GHL_SOURCE));
  for (const client of linked) {
    if (rosterContactIds.has(client.contactId)) continue;
    await db
      .update(retentionClients)
      .set({
        eligibility: eligibilityAfterRosterAbsence(client.eligibility),
        sourceSnapshot: {
          ...sourceSnapshotObject(client.sourceSnapshot),
          source: GHL_SOURCE,
          rosterPresent: false,
          absenceObservedAt: observedAt.toISOString(),
        },
      })
      .where(eq(retentionClients.id, client.clientId));
    await cancelOpenTasksForClient(db, client.clientId);
  }
}

const ROSTER_SETUP_ISSUES: Record<string, string> = {
  missing_active_cadence_workflow:
    "No verified active check-in workflow was found for this current-client roster record.",
  conflicting_active_cadence_workflows:
    "Multiple incompatible active check-in workflows were found for this roster record.",
  missing_source_owner:
    "The authoritative GHL source-owner field is blank; Head Coach review is required.",
  unresolved_source_owner:
    "The authoritative GHL Contact Owner could not be resolved in the current user directory; Head Coach review is required.",
  inactive_source_owner:
    "The authoritative GHL Contact Owner is inactive or deleted; Head Coach review is required.",
  inactive_or_deleted_source_owner:
    "The authoritative GHL Contact Owner is inactive or deleted; Head Coach review is required.",
  missing_source_owner_label:
    "The authoritative GHL Contact Owner has no current directory display name; Head Coach review is required.",
  inactive_source_owner_mapping:
    "The stored GHL Contact Owner mapping is inactive; Head Coach review is required.",
  inconsistent_source_owner_mapping:
    "The stored GHL Contact Owner mapping is inconsistent; Head Coach review is required.",
  invalid_deactivation_date:
    "The GHL deactivation-date baseline needs format review; client eligibility is unknown.",
  invalid_start_date: "The GHL start-date baseline needs format review.",
  invalid_client_end_date:
    "The GHL current end-date baseline needs format review.",
  invalid_resign_end_date:
    "The GHL resign end-date baseline needs format review.",
  invalid_resign_start_date:
    "The GHL resign start-date baseline needs format review.",
  incomplete_resignation_dates:
    "The GHL resignation date baseline is incomplete and needs review.",
  conflicting_end_dates_requires_renewal_review:
    "GHL end-date fields conflict; no date was selected without dated renewal context.",
  conflicting_current_and_old_client_tags:
    "GHL contains both current-client and old-client tags; eligibility needs review.",
  ambiguous_first_weekly_checkin_anchor:
    "The first weekly check-in anchor is not an unambiguous date and needs source review.",
  ambiguous_first_biweekly_checkin_anchor:
    "The first biweekly check-in anchor is not an unambiguous date and needs source review.",
};

async function ensureRosterSetupIssue(
  db: QueryDb,
  client: ClientRow,
  issueCodes: string[]
): Promise<void> {
  const insertedEvidenceIds: string[] = [];
  for (const code of issueCodes) {
    const summary = ROSTER_SETUP_ISSUES[code];
    if (!summary) continue;
    const type = `ghl_roster_${code}`.slice(0, 80);
    const existing = await db
      .select({ id: retentionEvidence.id })
      .from(retentionEvidence)
      .where(
        and(
          eq(retentionEvidence.clientId, client.id),
          eq(retentionEvidence.type, type)
        )
      )
      .limit(1);
    if (existing[0]) continue;
    const id = randomUUID();
    await db.insert(retentionEvidence).values({
      id,
      clientId: client.id,
      caseId: null,
      sourceEventId: null,
      at: new Date(),
      type,
      summary,
      source: "GHL roster setup review",
      confirmed: false,
    });
    insertedEvidenceIds.push(id);
  }
  if (!insertedEvidenceIds.length) return;
  // A roster baseline/setup update may refresh a case link, but must not turn
  // an import itself into new outreach work.
  const caseRow = await reassessClientCase(db, client.id, {
    suppressFollowUpTasks: true,
  });
  await db
    .update(retentionEvidence)
    .set({ caseId: caseRow.id })
    .where(inArray(retentionEvidence.id, insertedEvidenceIds));
}

async function findCycle(
  db: QueryDb,
  clientId: string,
  sourceCycleId: string | null | undefined,
  dueAt: Date | null
): Promise<CycleRow | undefined> {
  if (sourceCycleId) {
    const byKey = await db
      .select()
      .from(retentionCheckinCycles)
      .where(
        and(
          eq(retentionCheckinCycles.clientId, clientId),
          eq(retentionCheckinCycles.cycleKey, cycleKey(sourceCycleId, null))
        )
      )
      .limit(1);
    if (byKey[0]) return byKey[0];
  }
  if (dueAt) {
    const byDue = await db
      .select()
      .from(retentionCheckinCycles)
      .where(
        and(
          eq(retentionCheckinCycles.clientId, clientId),
          eq(retentionCheckinCycles.dueAt, dueAt)
        )
      )
      .limit(1);
    return byDue[0];
  }
  return undefined;
}

async function upsertScheduledCycle(
  db: QueryDb,
  client: ClientRow,
  input: GhlEventInput,
  dueAt: Date,
  openedAt: Date
): Promise<CycleRow> {
  const key = cycleKey(input.cycleId, dueAt);
  const existing = await findCycle(db, client.id, input.cycleId, dueAt);
  if (existing) {
    const incompatibleSurvey = Boolean(
      input.surveyId &&
        existing.expectedSurveyId &&
        input.surveyId !== existing.expectedSurveyId &&
        !interchangeableSurveyFamily(
          existing.cadence,
          existing.expectedSurveyId,
          input.surveyId
        )
    );
    if (existing.cadence !== input.cadence || incompatibleSurvey) {
      throw new SourceDataError(
        "The incoming cycle conflicts with the recorded cadence or survey mapping."
      );
    }
    return existing;
  }

  const id = randomUUID();
  await db.insert(retentionCheckinCycles).values({
    id,
    clientId: client.id,
    sourceCycleId: input.cycleId ?? null,
    cycleKey: key,
    dueAt,
    openedAt,
    status: "scheduled",
    submittedAt: null,
    submittedTimestampKnown: false,
    cadence: input.cadence!,
    expectedSurveyId: input.surveyId ?? null,
    source: GHL_SOURCE,
  });
  const created = await db
    .select()
    .from(retentionCheckinCycles)
    .where(eq(retentionCheckinCycles.id, id))
    .limit(1);
  return created[0]!;
}

export async function setSourceHealth(
  db: QueryDb,
  source: string,
  status: "awaiting_setup" | "configured" | "healthy" | "stale" | "error",
  description: string,
  options: { lastSuccessAt?: Date | null; lastError?: string | null } = {}
): Promise<void> {
  const existing = await db
    .select()
    .from(retentionSourceHealth)
    .where(eq(retentionSourceHealth.source, source))
    .limit(1);
  const values = {
    status,
    description: description.slice(0, 2000),
    lastSuccessAt:
      options.lastSuccessAt === undefined
        ? (existing[0]?.lastSuccessAt ?? null)
        : options.lastSuccessAt,
    lastError:
      options.lastError === undefined
        ? (existing[0]?.lastError ?? null)
        : (options.lastError?.slice(0, 300) ?? null),
  } as const;
  if (existing[0]) {
    await db
      .update(retentionSourceHealth)
      .set(values)
      .where(eq(retentionSourceHealth.id, existing[0].id));
  } else {
    await db
      .insert(retentionSourceHealth)
      .values({ id: randomUUID(), source, ...values });
  }
}

export async function recordSourceIssue(
  source: string,
  detail: string
): Promise<void> {
  const db = requireDb(await getDb());
  await setSourceHealth(
    db,
    source,
    "error",
    "Source payload requires configuration or data-quality review.",
    {
      lastError: detail.replace(/[\r\n]+/g, " ").slice(0, 300),
    }
  );
}

/** A coach login may bind only to an authoritative, active GHL source-owner ID. */
export async function assertGhlSourceOwnerForMembership(
  db: QueryDb,
  coachId: string
): Promise<void> {
  if (coachId === HEAD_ONLY_UNASSIGNED_COACH_ID) {
    throw new SourceDataError(
      "The Head Coach-only unassigned source bucket cannot be assigned to a coach login."
    );
  }
  await assertKnownSourceCoach(db, coachId);
}

export type GhlRosterSyncResult = {
  status: "healthy" | "awaiting_setup" | "error";
  contactsRead: number;
  clientsImported: number;
  setupIssues: number;
  cadenceGroups: { weekly: number; biweekly: number; monthly: number };
  currentOldTagConflicts: number;
  anchorAmbiguities: number;
  message: string;
};

/**
 * Explicit read-only source import. The complete exact-tag roster and every
 * cadence workflow group are read before the single database transaction. This
 * adapter never creates check-in cycles or derives a historical outcome from
 * baseline fields. A contact absent from a complete roster is retained as
 * historical, marked roster-absent/unknown, and never inferred cancelled.
 */
export async function syncGhlReadOnly(): Promise<GhlRosterSyncResult> {
  const db = requireDb(await getDb());
  if (!isGhlRosterReadConfigured()) {
    await setSourceHealth(
      db,
      GHL_ROSTER_SOURCE,
      "awaiting_setup",
      "GHL roster import awaits the protected runtime contact-read credential."
    );
    return {
      status: "awaiting_setup",
      contactsRead: 0,
      clientsImported: 0,
      setupIssues: 0,
      cadenceGroups: { weekly: 0, biweekly: 0, monthly: 0 },
      currentOldTagConflicts: 0,
      anchorAmbiguities: 0,
      message:
        "No GHL contact read was attempted because protected runtime setup is incomplete.",
    };
  }

  const startedAt = new Date();
  const runId = randomUUID();
  await db.insert(retentionSyncRuns).values({
    id: runId,
    source: GHL_ROSTER_SOURCE,
    runKind: "current_client_roster",
    status: "started",
    startedAt,
    recordsRead: 0,
  });
  await setSourceHealth(
    db,
    GHL_ROSTER_SOURCE,
    "configured",
    "Protected GHL contact-read setup is present; awaiting a completed exact-tag roster import.",
    { lastError: null }
  );

  try {
    const roster = await readCurrentGhlRoster();
    const importedAt = new Date();
    let clientsImported = 0;
    let setupIssues = 0;
    await db.transaction(async tx => {
      const trackerBaseline = await tx
        .select({ value: retentionSettings.value })
        .from(retentionSettings)
        .where(eq(retentionSettings.key, TRACKER_COACH_BASELINE_SETTINGS_KEY))
        .limit(1);
      const trackerFallbacks =
        parseTrackerCoachBaseline(trackerBaseline[0]?.value)?.mapping ?? {};
      for (const contact of roster.contacts) {
        const coach = await resolveGhlSourceOwner(
          tx,
          contact,
          trackerFallbacks[contact.contactId] ?? null
        );
        const client = await upsertGhlRosterClient(
          tx,
          contact,
          coach,
          importedAt
        );
        clientsImported += 1;
        const issueCodes = uniqueIssueCodes([
          ...contact.issues,
          ...coach.setupIssueCodes,
        ]);
        if (issueCodes.length) {
          setupIssues += 1;
          await ensureRosterSetupIssue(tx, client, issueCodes);
        }
      }
      // readCurrentGhlRoster returns only after complete exact-tag coverage;
      // reconcile absence only at this point, inside this same transaction.
      await reconcileAbsentGhlRosterClients(
        tx,
        new Set(roster.contacts.map(contact => contact.contactId)),
        importedAt
      );

      const baseline = await tx
        .select({ key: retentionSettings.key })
        .from(retentionSettings)
        .where(eq(retentionSettings.key, "monitoring_started_at"))
        .limit(1);
      if (!baseline[0]) {
        await tx.insert(retentionSettings).values({
          key: "monitoring_started_at",
          value: {
            at: importedAt.toISOString(),
            source: "GHL roster baseline",
          },
        });
      }
    });

    const detail = `Completed exact-tag GHL roster coverage for ${roster.contacts.length} contact(s); ${setupIssues} require setup review and ${roster.anchorAmbiguityCount} have ambiguous check-in anchor dates. Baseline dates are provisional only and no check-in cycles or outcomes were created.`;
    await db
      .update(retentionSyncRuns)
      .set({
        status: "succeeded",
        finishedAt: new Date(),
        recordsRead: roster.contacts.length,
        safeDetail: detail,
      })
      .where(eq(retentionSyncRuns.id, runId));
    await setSourceHealth(db, GHL_ROSTER_SOURCE, "healthy", detail, {
      lastSuccessAt: importedAt,
      lastError: null,
    });
    return {
      status: "healthy",
      contactsRead: roster.contacts.length,
      clientsImported,
      setupIssues,
      cadenceGroups: {
        weekly: roster.workflowMatches.weekly,
        biweekly: roster.workflowMatches.biweekly,
        monthly: roster.workflowMatches.monthly,
      },
      currentOldTagConflicts: roster.tagConflictCount,
      anchorAmbiguities: roster.anchorAmbiguityCount,
      message:
        "Read-only GHL roster baseline completed. Webhook delivery health is tracked separately and no check-in history was inferred.",
    };
  } catch (error) {
    const safe = safeErrorDetail(error, "GHL read-only roster import failed.");
    await db
      .update(retentionSyncRuns)
      .set({ status: "failed", finishedAt: new Date(), safeDetail: safe })
      .where(eq(retentionSyncRuns.id, runId));
    await setSourceHealth(
      db,
      GHL_ROSTER_SOURCE,
      "error",
      "GHL read-only roster import failed; no client risk or missed cycle was created.",
      { lastError: safe }
    );
    return {
      status: "error",
      contactsRead: 0,
      clientsImported: 0,
      setupIssues: 0,
      cadenceGroups: { weekly: 0, biweekly: 0, monthly: 0 },
      currentOldTagConflicts: 0,
      anchorAmbiguities: 0,
      message:
        "GHL roster import failed before a complete safe baseline could be recorded.",
    };
  }
}

function canonicalGhlEventPayload(input: GhlEventInput): string {
  // eventId is intentionally excluded: it is evaluated as a separate source
  // identity, while the remaining approved fields establish event meaning.
  return JSON.stringify({
    source: input.source,
    eventType: input.eventType,
    locationId: input.locationId,
    contactId: input.contactId,
    clientName: input.clientName?.trim() ?? null,
    clientEmail: input.clientEmail?.trim().toLowerCase() ?? null,
    coachId: input.coachId ?? null,
    coachName: input.coachName?.trim() ?? null,
    cadence: input.cadence ?? null,
    eligibility: input.eligibility ?? null,
    surveyId: input.surveyId ?? null,
    cycleId: input.cycleId ?? null,
    dueAt: input.dueAt ?? null,
    openedAt: input.openedAt ?? null,
    submittedAt: input.submittedAt ?? null,
    submissionTimestampKnown: input.submissionTimestampKnown ?? null,
    observation: input.observation ?? null,
    occurredAt: input.occurredAt,
  });
}

export function isSameGhlEventMeaning(
  input: GhlEventInput,
  semanticKey: string,
  stored: {
    source: string;
    eventKind: string;
    semanticKey: string;
    payload: unknown;
  }
): boolean {
  if (
    stored.source !== GHL_SOURCE ||
    stored.eventKind !== input.eventType ||
    stored.semanticKey !== semanticKey ||
    !stored.payload ||
    typeof stored.payload !== "object" ||
    Array.isArray(stored.payload)
  ) {
    return false;
  }
  return (
    canonicalGhlEventPayload(stored.payload as GhlEventInput) ===
    canonicalGhlEventPayload(input)
  );
}

async function eventAlreadyProcessed(
  db: QueryDb,
  input: GhlEventInput,
  semanticKey: string
): Promise<boolean> {
  const selectEvent = {
    source: retentionSourceEvents.source,
    eventKind: retentionSourceEvents.eventKind,
    semanticKey: retentionSourceEvents.semanticKey,
    payload: retentionSourceEvents.payload,
  };
  if (input.eventId) {
    const byEventId = await db
      .select(selectEvent)
      .from(retentionSourceEvents)
      .where(eq(retentionSourceEvents.eventId, input.eventId))
      .limit(1);
    if (byEventId[0]) {
      if (isSameGhlEventMeaning(input, semanticKey, byEventId[0])) return true;
      throw new SourceDataError(
        "The supplied GHL event ID conflicts with an immutable source event."
      );
    }
  }

  const bySemantic = await db
    .select(selectEvent)
    .from(retentionSourceEvents)
    .where(
      and(
        eq(retentionSourceEvents.source, GHL_SOURCE),
        eq(retentionSourceEvents.eventKind, input.eventType),
        eq(retentionSourceEvents.semanticKey, semanticKey)
      )
    )
    .limit(1);
  if (!bySemantic[0]) return false;
  if (isSameGhlEventMeaning(input, semanticKey, bySemantic[0])) return true;
  throw new SourceDataError(
    "The supplied GHL event conflicts with an immutable source event identity."
  );
}

function evidenceForEvent(
  input: GhlEventInput,
  eventId: string,
  clientId: string,
  cycle: CycleRow
) {
  const now = asDate(input.occurredAt, "occurredAt")!;
  if (input.eventType === "checkin_missed") {
    return {
      id: randomUUID(),
      clientId,
      caseId: null,
      sourceEventId: eventId,
      at: now,
      type: "check-in missed",
      summary: "A scheduled check-in was recorded as missed.",
      source: "GHL workflow outcome",
      confirmed: false,
    };
  }
  if (input.eventType === "checkin_completed") {
    const late = cycle.status === "late";
    return {
      id: randomUUID(),
      clientId,
      caseId: null,
      sourceEventId: eventId,
      at: asDate(input.submittedAt, "submittedAt") ?? now,
      type: late ? "late completion" : "check-in completed",
      summary:
        input.submissionTimestampKnown === false
          ? "A completion tag was observed; the actual submission timestamp is unknown."
          : late
            ? "A real submission arrived after a recorded missed cycle."
            : "A real check-in submission was recorded.",
      source: "GHL workflow outcome",
      confirmed: false,
    };
  }
  return null;
}

/**
 * Bounded, transaction-scoped ingestion. The immutable source event row is
 * inserted first to gate duplicate retries before it can create evidence/tasks.
 */
export async function ingestGhlEvent(
  input: GhlEventInput
): Promise<{ duplicate: boolean; clientId?: string; caseId?: string }> {
  const db = requireDb(await getDb());
  const occurredAt = asDate(input.occurredAt, "occurredAt")!;
  const dueAt = asDate(input.dueAt, "dueAt");
  const preflightIssue = eventChronologyIssue(input);
  if (preflightIssue) throw new SourceDataError(preflightIssue);
  const semantic = ghlEventSemanticKey(input, dueAt);

  if (await eventAlreadyProcessed(db, input, semantic))
    return { duplicate: true };

  try {
    return await db.transaction(async tx => {
      // Check inside the transaction as well; the unique indexes remain the final race guard.
      if (await eventAlreadyProcessed(tx, input, semantic))
        return { duplicate: true };
      const sourceEventId = randomUUID();
      await tx.insert(retentionSourceEvents).values({
        id: sourceEventId,
        source: GHL_SOURCE,
        eventId: input.eventId ?? null,
        eventKind: input.eventType,
        semanticKey: semantic,
        clientId: null,
        cycleId: null,
        occurredAt,
        payload: input,
      });

      const client = await upsertSourceClient(tx, input);
      if (input.eventType === "client_updated") {
        await tx
          .update(retentionSourceEvents)
          .set({ clientId: client.id })
          .where(eq(retentionSourceEvents.id, sourceEventId));
        await setSourceHealth(
          tx,
          GHL_EVENTS_SOURCE,
          "healthy",
          "Authenticated GHL outcome events are being received.",
          { lastSuccessAt: occurredAt, lastError: null }
        );
        return { duplicate: false, clientId: client.id };
      }

      if (client.eligibility !== ACTIVE_ELIGIBILITY) {
        throw new SourceDataError(
          "The client is not active; no new scheduled miss or completion can be applied."
        );
      }
      if (input.eventType === "cycle_opened" && !dueAt) {
        throw new SourceDataError(
          "cycle_opened requires the actual scheduled dueAt; no inferred schedule is accepted."
        );
      }

      let cycle = await findCycle(tx, client.id, input.cycleId, dueAt);
      if (!cycle) {
        if (!dueAt) {
          throw new SourceDataError(
            "A result event without an existing source cycle must include the actual dueAt."
          );
        }
        cycle = await upsertScheduledCycle(
          tx,
          client,
          input,
          dueAt,
          asDate(input.openedAt, "openedAt") ?? occurredAt
        );
      }

      const chronologyIssue = eventChronologyIssue(input, cycle);
      if (chronologyIssue) throw new SourceDataError(chronologyIssue);
      if (input.cadence !== cycle.cadence) {
        throw new SourceDataError(
          "The incoming cadence conflicts with the recorded cycle cadence."
        );
      }
      const workflowOutcomeMiss =
        input.eventType === "checkin_missed" &&
        input.observation === "workflow_outcome";
      if (
        input.eventType === "checkin_completed" ||
        (input.eventType === "checkin_missed" && !workflowOutcomeMiss)
      ) {
        const surveyIssue = surveyFamilyIssue(cycle.cadence, input.surveyId);
        if (surveyIssue) throw new SourceDataError(surveyIssue);
      }

      if (input.eventType === "cycle_opened") {
        await tx
          .update(retentionSourceEvents)
          .set({ clientId: client.id, cycleId: cycle.id })
          .where(eq(retentionSourceEvents.id, sourceEventId));
        await setSourceHealth(
          tx,
          GHL_EVENTS_SOURCE,
          "healthy",
          "Authenticated GHL cycle schedule events are being received.",
          { lastSuccessAt: occurredAt, lastError: null }
        );
        return { duplicate: false, clientId: client.id };
      }

      const transition = reconcileCycleOutcome(cycle.status, input.eventType);
      if (transition.kind === "conflict")
        throw new SourceDataError(transition.reason);
      if (transition.kind === "apply") {
        const submittedAt =
          input.eventType === "checkin_completed"
            ? asDate(input.submittedAt, "submittedAt")
            : null;
        await tx
          .update(retentionCheckinCycles)
          .set({
            status: transition.status,
            submittedAt,
            submittedTimestampKnown: Boolean(submittedAt),
          })
          .where(eq(retentionCheckinCycles.id, cycle.id));
        const updated = await tx
          .select()
          .from(retentionCheckinCycles)
          .where(eq(retentionCheckinCycles.id, cycle.id))
          .limit(1);
        cycle = updated[0]!;
      }
      await tx
        .update(retentionSourceEvents)
        .set({ clientId: client.id, cycleId: cycle.id })
        .where(eq(retentionSourceEvents.id, sourceEventId));
      const evidence = evidenceForEvent(input, sourceEventId, client.id, cycle);
      if (evidence) await tx.insert(retentionEvidence).values(evidence);
      await setSourceHealth(
        tx,
        GHL_EVENTS_SOURCE,
        "healthy",
        "Authenticated GHL outcome events are being received.",
        { lastSuccessAt: occurredAt, lastError: null }
      );
      const result = await reassessClientCase(tx, client.id, { sourceEventId });
      return {
        duplicate: transition.kind === "duplicate",
        clientId: client.id,
        caseId: result.id,
      };
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "The source event could not be processed.";
    if ((error as { code?: string }).code === "ER_DUP_ENTRY")
      return { duplicate: true };
    throw error;
  }
}

function isStoppingState(
  caseRow: CaseRow,
  interventions: InterventionRow[]
): boolean {
  if (caseRow.status === "Resolved" || caseRow.requestedSpace) return true;
  // A response from a prior episode must not cancel a later, genuinely new one.
  return hasEpisodeStoppingIntervention(interventions, caseRow.flaggedAt);
}

async function ensureTask(
  db: QueryDb,
  caseId: string,
  stage: FollowUpStage,
  dueAt: Date,
  title: string,
  options: { reopenStopped?: boolean } = {}
): Promise<void> {
  const existing = await db
    .select()
    .from(retentionFollowUpTasks)
    .where(
      and(
        eq(retentionFollowUpTasks.caseId, caseId),
        eq(retentionFollowUpTasks.stage, stage)
      )
    )
    .limit(1);
  if (existing[0]) {
    // A stage from an older episode may be rearmed only after fresh outreach in
    // the new episode. Normal reassessments never reopen a stopped task.
    if (options.reopenStopped && existing[0].state !== "open") {
      await db
        .update(retentionFollowUpTasks)
        .set({ state: "open", dueAt, title, completedAt: null })
        .where(eq(retentionFollowUpTasks.id, existing[0].id));
    }
    return;
  }
  try {
    await db.insert(retentionFollowUpTasks).values({
      id: randomUUID(),
      caseId,
      stage,
      dueAt,
      title,
      state: "open",
    });
  } catch (error) {
    // Unique(caseId, stage) makes simultaneous scans idempotent.
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
  }
}

async function cancelOpenTasks(db: QueryDb, caseId: string): Promise<void> {
  await db
    .update(retentionFollowUpTasks)
    .set({ state: "cancelled" })
    .where(
      and(
        eq(retentionFollowUpTasks.caseId, caseId),
        eq(retentionFollowUpTasks.state, "open")
      )
    );
}

async function syncManualInitialTaskDeadline(
  db: QueryDb,
  caseRow: CaseRow,
  dueAt: Date | null,
  createIfAbsent: boolean
): Promise<void> {
  const existing = await db
    .select()
    .from(retentionFollowUpTasks)
    .where(
      and(
        eq(retentionFollowUpTasks.caseId, caseRow.id),
        eq(retentionFollowUpTasks.stage, "initial")
      )
    )
    .limit(1);
  if (!dueAt) {
    if (existing[0]?.state === "open") {
      await db
        .update(retentionFollowUpTasks)
        .set({ state: "cancelled" })
        .where(eq(retentionFollowUpTasks.id, existing[0].id));
    }
    return;
  }
  if (existing[0]?.state === "open") {
    await db
      .update(retentionFollowUpTasks)
      .set({ dueAt })
      .where(eq(retentionFollowUpTasks.id, existing[0].id));
  } else if (!existing[0] && createIfAbsent) {
    await ensureTask(
      db,
      caseRow.id,
      "initial",
      dueAt,
      "Initial supportive outreach recommendation"
    );
  }
}

async function rearmTasksForNewEpisode(
  db: QueryDb,
  caseRow: CaseRow,
  initialDue: Date
): Promise<void> {
  // One task row per stage is retained by the schema. Cancel the old open
  // queue, then deliberately reset only the new episode's initial stage.
  // Later stages are reopened only after new dated outreach is recorded.
  await cancelOpenTasks(db, caseRow.id);
  const initial = await db
    .select()
    .from(retentionFollowUpTasks)
    .where(
      and(
        eq(retentionFollowUpTasks.caseId, caseRow.id),
        eq(retentionFollowUpTasks.stage, "initial")
      )
    )
    .limit(1);
  if (initial[0]) {
    await db
      .update(retentionFollowUpTasks)
      .set({ state: "open", dueAt: initialDue, completedAt: null })
      .where(eq(retentionFollowUpTasks.id, initial[0].id));
  } else {
    await ensureTask(
      db,
      caseRow.id,
      "initial",
      initialDue,
      "Initial supportive outreach recommendation"
    );
  }
}

async function maintainFollowUpTasks(
  db: QueryDb,
  caseRow: CaseRow,
  interventions: InterventionRow[],
  override: LifecycleOverride
): Promise<void> {
  if (isStoppingState(caseRow, interventions)) {
    await cancelOpenTasks(db, caseRow.id);
    return;
  }
  const riskNeedsFollowUp =
    caseRow.riskLevel === "YELLOW" || caseRow.riskLevel === "RED";
  const automaticInitialDue = riskNeedsFollowUp
    ? followUpDueAt("initial", caseRow.flaggedAt)
    : null;
  const initialDue = effectiveFollowUpDue(automaticInitialDue, override);
  if (hasManualFollowUpOverride(override)) {
    await syncManualInitialTaskDeadline(
      db,
      caseRow,
      initialDue,
      riskNeedsFollowUp
    );
    // An explicit null is an intentional cleared deadline, not permission for a
    // later automatic scan to recreate the queue.
    if (!initialDue) {
      await cancelOpenTasks(db, caseRow.id);
      if (override.rearmableTaskStages?.length) {
        await writeLifecycleOverride(db, caseRow.id, {
          ...override,
          rearmableTaskStages: [],
        });
      }
      return;
    }
  }
  if (!riskNeedsFollowUp || !initialDue) return;
  if (!hasManualFollowUpOverride(override)) {
    await ensureTask(
      db,
      caseRow.id,
      "initial",
      initialDue,
      "Initial supportive outreach recommendation"
    );
  }

  const outreach = interventions
    .filter(
      item =>
        item.kind === "outreach" &&
        item.at.getTime() >= caseRow.flaggedAt.getTime()
    )
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  if (!outreach) return;

  await db
    .update(retentionFollowUpTasks)
    .set({ state: "done", completedAt: outreach.at })
    .where(
      and(
        eq(retentionFollowUpTasks.caseId, caseRow.id),
        eq(retentionFollowUpTasks.stage, "initial"),
        eq(retentionFollowUpTasks.state, "open")
      )
    );
  const stageDetails: Array<[FollowUpStage, string]> = [
    ["follow_up", "Brief supportive follow-up recommendation"],
    ["final_follow_up", "Final supportive follow-up recommendation"],
    ["head_review", "Head Coach unresolved-case review"],
  ];
  for (const [stage, title] of stageDetails) {
    const due = followUpDueAt(stage, caseRow.flaggedAt, outreach.at);
    const episodeStartedAt = override.taskEpisodeStartedAt
      ? new Date(override.taskEpisodeStartedAt)
      : null;
    const reopenStopped = Boolean(
      episodeStartedAt &&
        outreach.at.getTime() >= episodeStartedAt.getTime() &&
        override.rearmableTaskStages?.includes(stage)
    );
    if (due)
      await ensureTask(db, caseRow.id, stage, due, title, { reopenStopped });
    if (reopenStopped) {
      override = {
        ...override,
        rearmableTaskStages:
          override.rearmableTaskStages?.filter(item => item !== stage) ?? [],
      };
      await writeLifecycleOverride(db, caseRow.id, override);
    }
  }
}

export async function reassessClientCase(
  db: QueryDb,
  clientId: string,
  options: {
    sourceEventId?: string;
    preserveManualStatus?: boolean;
    suppressFollowUpTasks?: boolean;
  } = {}
): Promise<CaseRow> {
  const client = (
    await db
      .select()
      .from(retentionClients)
      .where(eq(retentionClients.id, clientId))
      .limit(1)
  )[0];
  if (!client) throw new SourceDataError("Client record was not found.");
  const cycles = await db
    .select()
    .from(retentionCheckinCycles)
    .where(eq(retentionCheckinCycles.clientId, clientId))
    .orderBy(desc(retentionCheckinCycles.dueAt));
  const evidence = await db
    .select()
    .from(retentionEvidence)
    .where(eq(retentionEvidence.clientId, clientId))
    .orderBy(desc(retentionEvidence.at));
  const existing = (
    await db
      .select()
      .from(retentionCases)
      .where(eq(retentionCases.clientId, clientId))
      .limit(1)
  )[0];
  const interventions = existing
    ? await db
        .select()
        .from(retentionInterventions)
        .where(eq(retentionInterventions.caseId, existing.id))
        .orderBy(desc(retentionInterventions.at))
    : [];
  const outcomes: OutcomeRow[] = existing
    ? await db
        .select()
        .from(retentionOutcomes)
        .where(eq(retentionOutcomes.caseId, existing.id))
    : [];
  let override = existing ? await readLifecycleOverride(db, existing.id) : {};
  const recordedResolvedAt = latestRecordedResolvedAt([
    ...outcomes.map(item => ({ at: item.occurredAt, kind: item.kind })),
    ...interventions.map(item => ({ at: item.at, kind: item.kind })),
  ]);
  let resolvedAt =
    recordedResolvedAt ??
    (override.resolvedAt ? new Date(override.resolvedAt) : null);
  if (existing?.status === "Resolved" && !resolvedAt) {
    // Legacy rows may predate resolved outcomes. Freeze one conservative anchor
    // rather than letting unchanged old facts reopen them forever.
    resolvedAt = existing.updatedAt;
    override = { ...override, resolvedAt: resolvedAt.toISOString() };
    await writeLifecycleOverride(db, existing.id, override);
  }
  const episode = assessCurrentEpisode({
    caseStatus: existing?.status,
    requestedSpace: existing?.requestedSpace ?? false,
    resolvedAt,
    cycles: cycles.map(item => ({ dueAt: item.dueAt, status: item.status })),
    evidence: evidence.map(item => ({
      type: item.type,
      confirmed: item.confirmed,
      at: item.at,
      summary: item.summary,
    })),
    interventions: interventions.map(item => ({
      at: item.at,
      kind: item.kind,
    })),
    confirmedIntent: existing?.confirmedIntent,
    cadence: client.cadence as Cadence,
  });
  const assessment = episode.assessment;
  const now = new Date();
  if (episode.opensNewEpisode && existing) {
    override = {
      ...clearEpisodeOverrides(override),
      taskEpisodeStartedAt: now.toISOString(),
      rearmableTaskStages: ["follow_up", "final_follow_up", "head_review"],
    };
    await writeLifecycleOverride(db, existing.id, override);
  }
  const flaggedAt = episode.opensNewEpisode
    ? now
    : (existing?.flaggedAt ?? now);
  const automaticInitialFollowUp =
    assessment.riskLevel === "YELLOW" || assessment.riskLevel === "RED"
      ? followUpDueAt("initial", flaggedAt)
      : null;
  const initialFollowUp = effectiveFollowUpDue(
    automaticInitialFollowUp,
    override
  );
  const derivedStatus = defaultCaseStatus(
    assessment,
    episode.opensNewEpisode ? null : existing?.status
  );
  const manualStatusSuperseded = Boolean(
    existing &&
      override.manualStatus &&
      (episode.opensNewEpisode ||
        materiallyHigherRisk(existing.riskLevel, assessment.riskLevel))
  );
  if (manualStatusSuperseded && existing) {
    const { manualStatus: _ignored, ...withoutManualStatus } = override;
    override = withoutManualStatus;
    await writeLifecycleOverride(db, existing.id, override);
  }
  const status = existing?.requestedSpace
    ? existing.status
    : episode.opensNewEpisode || manualStatusSuperseded
      ? derivedStatus
      : (override.manualStatus ??
        (options.preserveManualStatus && existing
          ? existing.status
          : derivedStatus));
  const assessmentSource: "rules" | "coach-confirmed" =
    existing?.assessmentSource === "coach-confirmed"
      ? "coach-confirmed"
      : "rules";
  const values = {
    coachId: client.coachId,
    riskLevel: assessment.riskLevel,
    status,
    reason: assessment.reason,
    recommendedAction: assessment.recommendedAction,
    confidence: assessment.confidence,
    pattern: assessment.pattern,
    followUpDue: initialFollowUp,
    startDate: client.startDate,
    endDate: client.endDate,
    cadence: client.cadence,
    consecutiveMisses: assessment.consecutiveMisses,
    escalationRequired: assessment.escalationRequired,
    assessmentSource,
  };

  let result: CaseRow;
  if (existing) {
    await db
      .update(retentionCases)
      .set({ ...values, ...(episode.opensNewEpisode ? { flaggedAt } : {}) })
      .where(eq(retentionCases.id, existing.id));
    result = (
      await db
        .select()
        .from(retentionCases)
        .where(eq(retentionCases.id, existing.id))
        .limit(1)
    )[0]!;
  } else {
    const id = randomUUID();
    try {
      await db.insert(retentionCases).values({
        id,
        clientId,
        ...values,
        barrier: "Unknown",
        flaggedAt: now,
        confirmedIntent: null,
        suggestedMessage: null,
        requestedSpace: false,
        profileUrl: null,
      });
      result = (
        await db
          .select()
          .from(retentionCases)
          .where(eq(retentionCases.id, id))
          .limit(1)
      )[0]!;
    } catch (error) {
      if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
      result = (
        await db
          .select()
          .from(retentionCases)
          .where(eq(retentionCases.clientId, clientId))
          .limit(1)
      )[0]!;
    }
  }

  if (options.sourceEventId) {
    await db
      .update(retentionEvidence)
      .set({ caseId: result.id })
      .where(
        and(
          eq(retentionEvidence.sourceEventId, options.sourceEventId),
          isNull(retentionEvidence.caseId)
        )
      );
  }
  const currentInterventions = await db
    .select()
    .from(retentionInterventions)
    .where(eq(retentionInterventions.caseId, result.id))
    .orderBy(desc(retentionInterventions.at));
  if (
    episode.opensNewEpisode &&
    isEligibleForActiveRetentionWork(client) &&
    !options.suppressFollowUpTasks
  ) {
    const initialDue = followUpDueAt("initial", result.flaggedAt);
    if (initialDue) await rearmTasksForNewEpisode(db, result, initialDue);
  }
  if (!isEligibleForActiveRetentionWork(client)) {
    await cancelOpenTasks(db, result.id);
  } else if (!options.suppressFollowUpTasks) {
    await maintainFollowUpTasks(db, result, currentInterventions, override);
  }
  return result;
}

function toEvidence(item: EvidenceRow): EvidenceItem {
  return {
    id: item.id,
    date: item.at.toISOString(),
    type: item.type,
    summary: item.summary,
    source: item.source,
    ...(item.confirmed ? { confirmed: true } : {}),
  };
}

function toIntervention(item: InterventionRow): Intervention {
  return {
    id: item.id,
    at: item.at.toISOString(),
    kind: item.kind,
    note: item.note,
    author: item.author,
    outcome: item.outcome,
  };
}

function toCase(
  row: CaseRow,
  client: ClientRow,
  coachName: string,
  evidence: EvidenceRow[]
): RetentionCase {
  return {
    id: row.id,
    clientId: client.id,
    clientName: client.displayName,
    coachId: row.coachId,
    coachName,
    riskLevel: row.riskLevel,
    status: row.status,
    reason: row.reason,
    recommendedAction: row.recommendedAction,
    barrier: row.barrier,
    confidence: row.confidence,
    pattern: row.pattern,
    flaggedAt: row.flaggedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    followUpDue: iso(row.followUpDue),
    startDate: iso(row.startDate),
    endDate: iso(row.endDate),
    cadence: row.cadence,
    consecutiveMisses: row.consecutiveMisses,
    escalationRequired: row.escalationRequired,
    confirmedIntent: row.confirmedIntent,
    suggestedMessage: row.suggestedMessage,
    assessmentSource: row.assessmentSource,
    evidence: evidence.map(toEvidence),
    requestedSpace: row.requestedSpace,
    profileUrl: row.profileUrl,
  };
}

async function sourceHealth(db: QueryDb): Promise<SourceHealth[]> {
  const rows = await db.select().from(retentionSourceHealth);
  const settingRows = await db
    .select()
    .from(retentionSettings)
    .where(inArray(retentionSettings.key, ["verified_checkin_monitor", "monitoring_started_at"]));
  const checkinFallback = checkinSourceWhenUnstored(verifiedCheckinMonitorReady(
    settingRows.find(row => row.key === "verified_checkin_monitor")?.value,
    settingRows.find(row => row.key === "monitoring_started_at")?.value,
  ));
  const zoomFallback = zoomSourceWhenUnstored(zoomSyncEnabled());
  const stored = new Map(rows.map(row => [row.source, row]));
  const defaults: Array<{
    id: string;
    source: string;
    name: string;
    configured: boolean;
    description: string;
    staleAfterMs?: number;
  }> = [
    {
      id: "ghl_roster",
      source: GHL_ROSTER_SOURCE,
      name: "GHL current-client roster",
      configured: isGhlRosterReadConfigured(),
      description:
        "Read-only exact-tag contact baseline; roster coverage does not indicate webhook delivery health.",
    },
    {
      id: "ghl_events",
      source: GHL_EVENTS_SOURCE,
      name: "Optional GHL webhook receiver",
      configured: Boolean(ENV.webhookSecret),
      description: "Optional push integration, not required for the read-only survey polling connection. No existing GHL workflow is changed.",
    },
    {
      id: "ghl_surveys",
      source: "ghl_surveys",
      name: "GHL actual survey submissions",
      configured: isGhlRosterReadConfigured(),
      description: "Awaiting a complete read of actual submission IDs and timestamps from the three approved surveys.",
    },
    {
      id: "ghl_checkin_insights",
      source: "ghl_checkin_insights",
      name: "GHL written check-in insights",
      configured: isGhlRosterReadConfigured(),
      description:
        "Only allowlisted written responses from the three approved surveys are classified for Head Coach review; no client action is automated.",
    },
    {
      id: "checkin_monitor",
      source: "checkin_monitor",
      name: "Scheduled check-in coverage",
      configured: checkinFallback.status === "configured",
      description: checkinFallback.description,
    },
    {
      id: "trainerize",
      source: "trainerize",
      name: "Trainerize roster/activity",
      configured: Boolean(ENV.trainerizeApiToken && ENV.trainerizeGroupId),
      description:
        "Read-only roster configuration; workout/calendar verification remains pending.",
    },
    {
      id: "zoom",
      source: "zoom",
      name: "Zoom group-call attendance",
      configured: zoomFallback.status === "configured",
      staleAfterMs: CLIENT_SCORE_CONFIG.zoomFreshHours * 60 * 60 * 1000,
      description: zoomFallback.description,
    },
    {
      id: "client_tracker",
      source: "client_tracker",
      name: "Client Tracker reconciliation",
      configured: false,
      description:
        "Awaiting an approved one-time reconciliation or backend authorization.",
    },
  ];
  const now = Date.now();
  return defaults.map(item => {
    const row = stored.get(item.source);
    if (!row)
      return {
        id: item.id,
        name: item.name,
        status: item.configured ? "configured" : "awaiting_setup",
        lastSuccessAt: null,
        description: item.description,
      };
    const stale =
      row.status === "healthy" &&
      row.lastSuccessAt &&
      now - row.lastSuccessAt.getTime() > (item.staleAfterMs ?? STALE_AFTER_MS);
    return {
      id: item.id,
      name: item.name,
      status: stale ? "stale" : row.status,
      lastSuccessAt: iso(row.lastSuccessAt),
      description: row.description,
      ...(row.lastError ? { error: row.lastError } : {}),
    };
  });
}

async function coachesForScope(
  db: QueryDb,
  access: LiveAccess
): Promise<Map<string, string>> {
  const memberships =
    access.role === "head_coach"
      ? await db
          .select()
          .from(retentionMemberships)
          .where(ne(retentionMemberships.role, "pending"))
      : await db
          .select()
          .from(retentionMemberships)
          .where(eq(retentionMemberships.coachId, access.coachId!));
  const mappings =
    access.role === "head_coach"
      ? await db
          .select({
            coachId: retentionSourceOwnerMappings.coachId,
            sourceOwnerLabel: retentionSourceOwnerMappings.sourceOwnerLabel,
          })
          .from(retentionSourceOwnerMappings)
          .where(
            and(
              eq(retentionSourceOwnerMappings.source, GHL_SOURCE),
              eq(retentionSourceOwnerMappings.active, true)
            )
          )
      : await db
          .select({
            coachId: retentionSourceOwnerMappings.coachId,
            sourceOwnerLabel: retentionSourceOwnerMappings.sourceOwnerLabel,
          })
          .from(retentionSourceOwnerMappings)
          .where(
            and(
              eq(retentionSourceOwnerMappings.source, GHL_SOURCE),
              eq(retentionSourceOwnerMappings.active, true),
              eq(retentionSourceOwnerMappings.coachId, access.coachId!)
            )
          );
  const names = new Map(
    memberships
      .filter(row => row.coachId)
      .map(row => [row.coachId!, row.name])
  );
  // Mapping labels describe source assignment and deliberately do not create
  // membership or login access. They take precedence only for display.
  for (const mapping of mappings)
    names.set(mapping.coachId, mapping.sourceOwnerLabel);
  if (access.role === "head_coach")
    names.set(HEAD_ONLY_UNASSIGNED_COACH_ID, "Unassigned · Head Coach review");
  return names;
}

function followUpTask(
  row: typeof retentionFollowUpTasks.$inferSelect,
  caseRow: RetentionCase
): FollowUpTask | null {
  if (row.state === "cancelled") return null;
  const status =
    row.state === "done"
      ? "done"
      : row.dueAt.getTime() <= Date.now()
        ? "due"
        : "upcoming";
  return {
    id: row.id,
    caseId: row.caseId,
    clientName: caseRow.clientName,
    coachName: caseRow.coachName,
    dueAt: row.dueAt.toISOString(),
    title: row.title,
    status,
  };
}

async function reportsForCases(
  db: QueryDb,
  cases: RetentionCase[]
): Promise<ReportMetric[]> {
  const ids = cases.map(item => item.id);
  if (!ids.length) return buildRetentionReport({ cases });
  const [interventions, outcomes, tasks] = await Promise.all([
    db
      .select()
      .from(retentionInterventions)
      .where(inArray(retentionInterventions.caseId, ids)),
    db
      .select()
      .from(retentionOutcomes)
      .where(inArray(retentionOutcomes.caseId, ids)),
    db
      .select()
      .from(retentionFollowUpTasks)
      .where(inArray(retentionFollowUpTasks.caseId, ids)),
  ]);
  return buildRetentionReport({ cases, interventions, outcomes, tasks });
}

function setupReviewDisplayCase(
  caseRow: RetentionCase,
  client: ClientRow
): RetentionCase {
  if (
    client.eligibility !== "unknown" ||
    rosterPresence(client.sourceSnapshot) !== true
  ) {
    return caseRow;
  }
  return {
    ...caseRow,
    riskLevel: "INSUFFICIENT DATA",
    reason:
      "Current roster setup review is required before making a retention-risk assessment.",
    recommendedAction:
      "Resolve the roster setup issue; no retention outreach is recommended from this record.",
    followUpDue: null,
    consecutiveMisses: 0,
    escalationRequired: false,
  };
}

export async function getLiveDashboard(
  access: LiveAccess,
  input: { view?: "head" | "coach"; coachId?: string }
): Promise<DashboardData> {
  const db = requireDb(await getDb());
  const requestedCoach =
    access.role === "head_coach" && input.view === "coach"
      ? input.coachId
      : undefined;
  const scope = activeCaseWhere(access, requestedCoach);
  const rows = scope
    ? await db
        .select()
        .from(retentionCases)
        .where(scope)
        .orderBy(desc(retentionCases.updatedAt))
    : await db
        .select()
        .from(retentionCases)
        .orderBy(desc(retentionCases.updatedAt));
  const clientIds = rows.map(row => row.clientId);
  const clients = clientIds.length
    ? await db
        .select()
        .from(retentionClients)
        .where(inArray(retentionClients.id, clientIds))
    : [];
  const clientsById = new Map(clients.map(row => [row.id, row]));
  const caseIds = rows.map(row => row.id);
  const evidence = caseIds.length
    ? await db
        .select()
        .from(retentionEvidence)
        .where(inArray(retentionEvidence.caseId, caseIds))
        .orderBy(desc(retentionEvidence.at))
    : [];
  const evidenceByCase = new Map<string, EvidenceRow[]>();
  for (const item of evidence)
    if (item.caseId)
      evidenceByCase.set(item.caseId, [
        ...(evidenceByCase.get(item.caseId) ?? []),
        item,
      ]);
  const coachNames = await coachesForScope(db, access);
  const mappedRecords = rows.flatMap(row => {
    const client = clientsById.get(row.clientId);
    return client
      ? [
          {
            client,
            case: toCase(
              row,
              client,
              coachNames.get(row.coachId) ?? "Assigned coach",
              evidenceByCase.get(row.id) ?? []
            ),
          },
        ]
      : [];
  });
  // Reports deliberately retain the complete authorized historical denominator,
  // not merely the clients visible in the current actionable worklist.
  const historicalCases = mappedRecords.map(item => item.case);
  const mappedCases = mappedRecords
    .filter(item => isVisibleCurrentWorklistClient(item.client))
    .map(item => setupReviewDisplayCase(item.case, item.client));
  const visibleCoachIds = new Set(mappedCases.map(item => item.coachId));
  const visibleCaseIds = mappedCases.map(item => item.id);
  const tasks = visibleCaseIds.length
    ? await db
        .select()
        .from(retentionFollowUpTasks)
        .where(inArray(retentionFollowUpTasks.caseId, visibleCaseIds))
    : [];
  const caseById = new Map(mappedCases.map(item => [item.id, item]));
  const mappedTasks = tasks.flatMap(task => {
    const item = caseById.get(task.caseId);
    const result = item ? followUpTask(task, item) : null;
    return result ? [result] : [];
  });
  const [health, reports, baseline] = await Promise.all([
    sourceHealth(db),
    reportsForCases(db, historicalCases),
    db
      .select()
      .from(retentionSettings)
      .where(eq(retentionSettings.key, "monitoring_started_at"))
      .limit(1),
  ]);
  const monitoringStartedAt =
    baseline[0] &&
    typeof baseline[0].value === "object" &&
    baseline[0].value &&
    "at" in baseline[0].value
      ? String((baseline[0].value as { at?: unknown }).at ?? "") || null
      : null;
  return {
    mode: "live",
    role: access.role,
    viewerName: access.name,
    monitoringStartedAt,
    cases: mappedCases,
    coaches: Array.from(coachNames).filter(([id]) => visibleCoachIds.has(id)).map(([id, name]) => ({
      id,
      name,
      email: null,
    })),
    tasks: mappedTasks,
    sources: health,
    summary: {
      requiringAttention: mappedCases.filter(
        item => item.riskLevel === "YELLOW" || item.riskLevel === "RED"
      ).length,
      highRisk: mappedCases.filter(item => item.riskLevel === "RED").length,
      earlyWarning: mappedCases.filter(item => item.riskLevel === "YELLOW")
        .length,
      followUpsDue: mappedTasks.filter(item => item.status === "due").length,
      improving: mappedCases.filter(item => item.status === "Improving").length,
      insufficientData: mappedCases.filter(
        item => item.riskLevel === "INSUFFICIENT DATA"
      ).length,
    },
    reports,
    notice:
      "Live data is restricted to approved staff scope. Follow-up tasks are in-app recommendations only; no client messages are sent.",
  };
}

export async function getLiveCaseDetail(
  access: LiveAccess,
  id: string
): Promise<CaseDetail> {
  const db = requireDb(await getDb());
  const caseRow = (
    await db.select().from(retentionCases).where(caseWhere(id, access)).limit(1)
  )[0];
  if (!caseRow)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Case not found in your authorized scope.",
    });
  const clientWhere =
    access.role === "head_coach"
      ? eq(retentionClients.id, caseRow.clientId)
      : and(
          eq(retentionClients.id, caseRow.clientId),
          eq(retentionClients.coachId, access.coachId!)
        );
  const client = (
    await db.select().from(retentionClients).where(clientWhere).limit(1)
  )[0];
  if (!client)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Client not found in your authorized scope.",
    });
  const [evidence, cycles, interventions, coachNames, activity] =
    await Promise.all([
      db
        .select()
        .from(retentionEvidence)
        .where(eq(retentionEvidence.caseId, caseRow.id))
        .orderBy(desc(retentionEvidence.at)),
      db
        .select()
        .from(retentionCheckinCycles)
        .where(eq(retentionCheckinCycles.clientId, client.id))
        .orderBy(desc(retentionCheckinCycles.dueAt)),
      db
        .select()
        .from(retentionInterventions)
        .where(eq(retentionInterventions.caseId, caseRow.id))
        .orderBy(desc(retentionInterventions.at)),
      coachesForScope(db, access),
      db
        .select()
        .from(retentionActivityAggregates)
        .where(eq(retentionActivityAggregates.clientId, client.id))
        .orderBy(desc(retentionActivityAggregates.observedAt))
        .limit(1),
    ]);
  const activityEvidence: EvidenceRow[] = activity[0]
    ? [
        {
          id: `activity-${activity[0].id}`,
          clientId: client.id,
          caseId: caseRow.id,
          sourceEventId: null,
          at: activity[0].observedAt,
          type: "tracked workout activity",
          summary: `Informational Trainerize aggregate for ${activity[0].periodStart}–${activity[0].periodEnd}: ${activity[0].trackedWorkouts} tracked workout item(s), ${activity[0].pastScheduledWorkouts} past scheduled workout item(s), ${activity[0].trackedCardio} tracked cardio item(s), and ${activity[0].pastScheduledCardio} past scheduled cardio item(s). This does not change retention risk.`,
          source: "Trainerize read-only aggregate",
          confirmed: false,
          createdAt: activity[0].createdAt,
        },
      ]
    : [];
  return {
    ...toCase(caseRow, client, coachNames.get(caseRow.coachId) ?? "Assigned coach", [
      ...activityEvidence,
      ...evidence,
    ]),
    cycles: cycles.map(item => ({
      id: item.id,
      dueAt: item.dueAt.toISOString(),
      openedAt: item.openedAt.toISOString(),
      status: item.status,
      submittedAt: iso(item.submittedAt),
      cadence: item.cadence,
    })),
    interventions: interventions.map(toIntervention),
  };
}

export async function updateLiveCase(
  access: LiveAccess,
  input: {
    id: string;
    status: CaseStatus;
    followUpDue?: string | null;
    barrier?: string;
    confirmedIntent?: string | null;
    requestedSpace?: boolean;
  }
): Promise<CaseDetail> {
  const db = requireDb(await getDb());
  const existing = (
    await db
      .select()
      .from(retentionCases)
      .where(caseWhere(input.id, access))
      .limit(1)
  )[0];
  if (!existing)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Case not found in your authorized scope.",
    });
  const patch: Partial<typeof retentionCases.$inferInsert> = {
    status: input.status,
  };
  const requestedDue =
    input.followUpDue === undefined
      ? undefined
      : input.followUpDue
        ? asDate(input.followUpDue, "followUpDue")
        : null;
  if (requestedDue !== undefined) patch.followUpDue = requestedDue;
  if (input.barrier !== undefined)
    patch.barrier = input.barrier.trim() || "Unknown";
  if (input.confirmedIntent !== undefined)
    patch.confirmedIntent = input.confirmedIntent?.trim() || null;
  if (input.requestedSpace !== undefined)
    patch.requestedSpace = input.requestedSpace;
  if (input.confirmedIntent !== undefined || input.barrier !== undefined)
    patch.assessmentSource = "coach-confirmed";
  await db.update(retentionCases).set(patch).where(caseWhere(input.id, access));
  let override = await readLifecycleOverride(db, existing.id);
  override = { ...override, manualStatus: input.status };
  if (requestedDue !== undefined)
    override = manualFollowUpOverride(override, requestedDue);
  if (input.status === "Resolved")
    override = { ...override, resolvedAt: new Date().toISOString() };
  await writeLifecycleOverride(db, existing.id, override);
  if (input.confirmedIntent?.trim()) {
    await db
      .insert(retentionEvidence)
      .values({
        id: randomUUID(),
        clientId: existing.clientId,
        caseId: existing.id,
        at: new Date(),
        type: "confirmed_intent",
        summary: input.confirmedIntent.trim(),
        source: "coach record",
        confirmed: true,
      });
  }
  if (input.requestedSpace) {
    await db
      .insert(retentionOutcomes)
      .values({
        id: randomUUID(),
        caseId: existing.id,
        clientId: existing.clientId,
        kind: "space_requested",
        note: "Coach recorded a request for space.",
        confirmed: true,
        occurredAt: new Date(),
      });
    await cancelOpenTasks(db, existing.id);
  }
  if (input.status === "Resolved") {
    await db
      .insert(retentionOutcomes)
      .values({
        id: randomUUID(),
        caseId: existing.id,
        clientId: existing.clientId,
        kind: "resolved",
        note: "Coach marked the case resolved.",
        confirmed: true,
        occurredAt: new Date(),
      });
    await cancelOpenTasks(db, existing.id);
  }
  await reassessClientCase(db, existing.clientId, {
    preserveManualStatus: true,
  });
  return getLiveCaseDetail(access, input.id);
}

const OUTCOME_KINDS = new Set([
  "response",
  "resolved",
  "requested_space",
  "false_positive",
  "cancelled",
  "renewed",
  "reengaged",
]);
const HUMAN_CONCERN_KINDS = new Set([
  "serious_complaint",
  "cancellation_intent",
  "worsening_unresolved_concern",
]);

export async function addLiveIntervention(
  access: LiveAccess,
  input: { caseId: string; kind: string; note: string; outcome?: string }
): Promise<Intervention> {
  const db = requireDb(await getDb());
  const caseRow = (
    await db
      .select()
      .from(retentionCases)
      .where(caseWhere(input.caseId, access))
      .limit(1)
  )[0];
  if (!caseRow)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Case not found in your authorized scope.",
    });
  const at = new Date();
  const id = randomUUID();
  await db
    .insert(retentionInterventions)
    .values({
      id,
      caseId: caseRow.id,
      clientId: caseRow.clientId,
      at,
      kind: input.kind,
      note: input.note,
      author: access.name,
      outcome: input.outcome ?? null,
    });
  if (HUMAN_CONCERN_KINDS.has(input.kind)) {
    await db
      .insert(retentionEvidence)
      .values({
        id: randomUUID(),
        clientId: caseRow.clientId,
        caseId: caseRow.id,
        at,
        type: input.kind,
        summary: input.note,
        source: "coach record",
        confirmed: true,
      });
  }
  const outcome =
    input.outcome ?? (OUTCOME_KINDS.has(input.kind) ? input.kind : null);
  if (outcome) {
    await db
      .insert(retentionOutcomes)
      .values({
        id: randomUUID(),
        caseId: caseRow.id,
        clientId: caseRow.clientId,
        kind: outcome,
        note: input.note,
        confirmed: true,
        occurredAt: at,
      });
  }
  if (input.kind === "resolved")
    await db
      .update(retentionCases)
      .set({ status: "Resolved" })
      .where(caseWhere(caseRow.id, access));
  if (input.kind === "requested_space")
    await db
      .update(retentionCases)
      .set({ requestedSpace: true, status: "Awaiting response" })
      .where(caseWhere(caseRow.id, access));
  const updated = await reassessClientCase(db, caseRow.clientId, {
    preserveManualStatus: true,
  });
  const recorded = (
    await db
      .select()
      .from(retentionInterventions)
      .where(
        and(
          eq(retentionInterventions.id, id),
          eq(retentionInterventions.caseId, updated.id)
        )
      )
      .limit(1)
  )[0];
  return toIntervention(recorded!);
}

export async function runBoundedReassessment(
  limit = 100
): Promise<{ reassessed: number; cancelledTasks: number }> {
  const db = requireDb(await getDb());
  const boundedLimit = Math.min(Math.max(limit, 1), 200);
  const storedCursor = await db
    .select({ value: retentionSettings.value })
    .from(retentionSettings)
    .where(eq(retentionSettings.key, REASSESSMENT_CURSOR_SETTINGS_KEY))
    .limit(1);
  const cursor =
    storedCursor[0]?.value &&
    typeof storedCursor[0].value === "object" &&
    !Array.isArray(storedCursor[0].value)
      ? (storedCursor[0].value as { clientId?: unknown }).clientId
      : null;
  const cursorId = typeof cursor === "string" ? cursor : null;
  const afterCursor = await db
    .select({
      id: retentionClients.id,
      sourceSnapshot: retentionClients.sourceSnapshot,
    })
    .from(retentionClients)
    .where(
      and(
        eq(retentionClients.eligibility, ACTIVE_ELIGIBILITY),
        cursorId ? gt(retentionClients.id, cursorId) : undefined
      )
    )
    .orderBy(asc(retentionClients.id))
    .limit(boundedLimit);
  const wrapped =
    cursorId && afterCursor.length < boundedLimit
      ? await db
          .select({
            id: retentionClients.id,
            sourceSnapshot: retentionClients.sourceSnapshot,
          })
          .from(retentionClients)
          .where(
            and(
              eq(retentionClients.eligibility, ACTIVE_ELIGIBILITY),
              lte(retentionClients.id, cursorId)
            )
          )
          .orderBy(asc(retentionClients.id))
          .limit(boundedLimit - afterCursor.length)
      : [];
  const page = fairCursorPage({ afterCursor, wrapped, limit: boundedLimit });
  let reassessed = 0;
  for (const row of page.items) {
    if (
      !isEligibleForActiveRetentionWork({
        eligibility: ACTIVE_ELIGIBILITY,
        sourceSnapshot: row.sourceSnapshot,
      })
    ) {
      continue;
    }
    await reassessClientCase(db, row.id);
    reassessed += 1;
  }
  const health = await db
    .select()
    .from(retentionSourceHealth)
    .where(eq(retentionSourceHealth.status, "healthy"));
  const now = Date.now();
  for (const item of health) {
    if (
      item.lastSuccessAt &&
      now - item.lastSuccessAt.getTime() > STALE_AFTER_MS
    ) {
      await setSourceHealth(
        db,
        item.source,
        "stale",
        "The latest successful source activity is older than the configured health window.",
        { lastSuccessAt: item.lastSuccessAt }
      );
    }
  }
  // Write only after the bounded pass completes. A failure above leaves the
  // previous cursor intact, making retries safe instead of skipping clients.
  const cursorValue = { clientId: page.nextCursor };
  if (storedCursor[0]) {
    await db
      .update(retentionSettings)
      .set({ value: cursorValue })
      .where(eq(retentionSettings.key, REASSESSMENT_CURSOR_SETTINGS_KEY));
  } else {
    try {
      await db
        .insert(retentionSettings)
        .values({ key: REASSESSMENT_CURSOR_SETTINGS_KEY, value: cursorValue });
    } catch (error) {
      if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
      await db
        .update(retentionSettings)
        .set({ value: cursorValue })
        .where(eq(retentionSettings.key, REASSESSMENT_CURSOR_SETTINGS_KEY));
    }
  }
  return { reassessed, cancelledTasks: 0 };
}

export async function publicAccessInfo(
  access: LiveAccess
): Promise<AccessInfo> {
  return {
    role: access.role,
    name: access.name,
    email: access.email,
    coachId: access.coachId,
  };
}
