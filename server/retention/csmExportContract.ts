import { z } from "zod";

export const CSM_EXPORT_PATH = "/api/exports/csm/clients";
export const CSM_SOURCE_NAMES = [
  "ghl_roster",
  "ghl_surveys",
  "checkin_monitor",
  "trainerize",
] as const;

export const CSM_REASON_TEXTS = {
  CASE_RESOLVED: "Coach marked the case resolved.",
  REPEATED_SCHEDULED_MISSES: "Repeated scheduled check-ins missed.",
  ISOLATED_SCHEDULED_MISS:
    "One scheduled check-in missed; no high-risk inference.",
  RECORDED_ENGAGEMENT: "Engagement is recorded in the existing assessment.",
  BELOW_RISK_THRESHOLD:
    "Recorded outcomes do not meet the existing risk threshold.",
  SCHEDULE_OR_DATA_UNVERIFIED:
    "Schedule or source coverage needs verification.",
  HEAD_COACH_REVIEW: "Head Coach review required.",
  DASHBOARD_REVIEW: "Review the existing dashboard assessment.",
} as const;

export type CsmReasonCode = keyof typeof CSM_REASON_TEXTS;

/** Literal rule strings only. Repeated misses must be matched by SQL against
 * the stored miss count, never by selecting/exporting a raw reason here. */
export const CSM_CANONICAL_REASON_RULES = [
  {
    riskLevel: "GREEN",
    reason: "The coach recorded this case as resolved.",
    code: "CASE_RESOLVED",
  },
  {
    riskLevel: "RED",
    reason:
      "A coach-confirmed serious complaint or cancellation intention is recorded.",
    code: "HEAD_COACH_REVIEW",
  },
  {
    riskLevel: "RED",
    reason:
      "Multiple dated, coach-confirmed unresolved worsening concerns are recorded.",
    code: "HEAD_COACH_REVIEW",
  },
  {
    riskLevel: "INSUFFICIENT DATA",
    reason:
      "No reliable scheduled outcome is recorded; schedule or source data needs verification.",
    code: "SCHEDULE_OR_DATA_UNVERIFIED",
  },
  {
    riskLevel: "GREEN",
    reason:
      "One scheduled check-in was missed; this alone is not a high-risk signal.",
    code: "ISOLATED_SCHEDULED_MISS",
  },
  {
    riskLevel: "GREEN",
    reason:
      "A recorded late completion or coach-documented response shows current engagement.",
    code: "RECORDED_ENGAGEMENT",
  },
  {
    riskLevel: "GREEN",
    reason:
      "Recorded check-in outcomes do not currently meet a retention-risk threshold.",
    code: "BELOW_RISK_THRESHOLD",
  },
] as const satisfies ReadonlyArray<{
  riskLevel: string;
  reason: string;
  code: CsmReasonCode;
}>;

export type CsmClientReadRow = {
  clientId: string;
  clientName: string;
  coachId: string;
  coachLabel: string | null;
  ownerKind: unknown;
  coachOrigin: unknown;
  caseId: string | null;
  riskLevel: string | null;
  safeReasonCode: string | null;
  followUpDue: unknown;
  rosterImportedAt: unknown;
  caseUpdatedAt: unknown;
};

export type CsmReadSnapshot = {
  clientRows: CsmClientReadRow[];
  sourceRows: Array<{
    source: string;
    status: unknown;
    lastSuccessAt: unknown;
  }>;
  settings: {
    monitoringEnabled: unknown;
    monitoringStartedAt: unknown;
    weeklyEnabled: unknown;
    biweeklyEnabled: unknown;
    trackerImportedAt: unknown;
  };
  monitorRun: { status: unknown; finishedAt: unknown } | null;
};

const riskLevelSchema = z.enum(["GREEN", "YELLOW", "RED", "INSUFFICIENT DATA"]);
type TrafficLight = z.infer<typeof riskLevelSchema>;
const reasonTrafficLights: Record<CsmReasonCode, TrafficLight | null> = {
  CASE_RESOLVED: "GREEN",
  REPEATED_SCHEDULED_MISSES: "YELLOW",
  ISOLATED_SCHEDULED_MISS: "GREEN",
  RECORDED_ENGAGEMENT: "GREEN",
  BELOW_RISK_THRESHOLD: "GREEN",
  SCHEDULE_OR_DATA_UNVERIFIED: "INSUFFICIENT DATA",
  HEAD_COACH_REVIEW: "RED",
  DASHBOARD_REVIEW: null,
};

/** Closed output combinations, not risk-assessment rules. Generic fallback
 * preserves a valid stored light; a missing assessment has no reason at all.
 */
export const CSM_ALLOWED_REASON_CODES = {
  GREEN: ["CASE_RESOLVED", "ISOLATED_SCHEDULED_MISS", "RECORDED_ENGAGEMENT", "BELOW_RISK_THRESHOLD", "DASHBOARD_REVIEW"],
  YELLOW: ["REPEATED_SCHEDULED_MISSES", "DASHBOARD_REVIEW"],
  RED: ["HEAD_COACH_REVIEW", "DASHBOARD_REVIEW"],
  "INSUFFICIENT DATA": ["SCHEDULE_OR_DATA_UNVERIFIED", "DASHBOARD_REVIEW"],
} as const satisfies Record<TrafficLight, readonly CsmReasonCode[]>;

const inputTimestampSchema = z.iso.datetime({ offset: true });
const utcTimestampSchema = z.iso.datetime();
const nullableTimestampSchema = utcTimestampSchema.nullable();
const displayNameSchema = z.string().min(1).max(320);
const internalIdSchema = z.string().min(1);

function normalizeTimestamp(
  value: unknown,
  now: Date,
  allowFuture: boolean
): string | null {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  let milliseconds: number;
  if (value instanceof Date) {
    milliseconds = value.getTime();
  } else if (
    typeof value === "string" &&
    inputTimestampSchema.safeParse(value).success
  ) {
    milliseconds = Date.parse(value);
  } else {
    return null;
  }
  if (
    !Number.isFinite(milliseconds) ||
    (!allowFuture && milliseconds > now.getTime())
  ) {
    return null;
  }
  const iso = new Date(milliseconds).toISOString();
  return utcTimestampSchema.safeParse(iso).success ? iso : null;
}

/** Freshness/coverage timestamps are unknown if invalid or future-dated.
 * Stored follow-up deadlines use the private future-permitting normalizer. */
export function safeCsmTimestamp(value: unknown, now: Date): string | null {
  return normalizeTimestamp(value, now, false);
}

const reasonSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal("CASE_RESOLVED"), text: z.literal(CSM_REASON_TEXTS.CASE_RESOLVED) }).strict(),
  z.object({ code: z.literal("REPEATED_SCHEDULED_MISSES"), text: z.literal(CSM_REASON_TEXTS.REPEATED_SCHEDULED_MISSES) }).strict(),
  z.object({ code: z.literal("ISOLATED_SCHEDULED_MISS"), text: z.literal(CSM_REASON_TEXTS.ISOLATED_SCHEDULED_MISS) }).strict(),
  z.object({ code: z.literal("RECORDED_ENGAGEMENT"), text: z.literal(CSM_REASON_TEXTS.RECORDED_ENGAGEMENT) }).strict(),
  z.object({ code: z.literal("BELOW_RISK_THRESHOLD"), text: z.literal(CSM_REASON_TEXTS.BELOW_RISK_THRESHOLD) }).strict(),
  z.object({ code: z.literal("SCHEDULE_OR_DATA_UNVERIFIED"), text: z.literal(CSM_REASON_TEXTS.SCHEDULE_OR_DATA_UNVERIFIED) }).strict(),
  z.object({ code: z.literal("HEAD_COACH_REVIEW"), text: z.literal(CSM_REASON_TEXTS.HEAD_COACH_REVIEW) }).strict(),
  z.object({ code: z.literal("DASHBOARD_REVIEW"), text: z.literal(CSM_REASON_TEXTS.DASHBOARD_REVIEW) }).strict(),
]);

const assignedCoachSchema = z.object({
  id: internalIdSchema.nullable(),
  name: displayNameSchema.nullable(),
  source: z.enum([
    "GHL_CONTACT_OWNER",
    "GHL_CUSTOM_FIELD",
    "TRACKER_REFERENCE",
    "UNASSIGNED",
    "UNKNOWN",
  ]),
}).strict().refine(
  coach => coach.source === "UNASSIGNED"
    ? coach.id === null && coach.name === null
    : coach.id !== null && coach.name !== null,
  { message: "Invalid assignment projection." }
);

const clientSchema = z.object({
  clientId: internalIdSchema,
  clientName: displayNameSchema,
  assignedCoach: assignedCoachSchema,
  trafficLight: riskLevelSchema.nullable(),
  riskReason: reasonSchema.nullable(),
  followUpDate: nullableTimestampSchema,
  sourceFreshness: z.object({
    rosterImportedAt: nullableTimestampSchema,
    caseUpdatedAt: nullableTimestampSchema,
  }).strict(),
}).strict().refine(
  client => client.trafficLight === null
    ? client.riskReason === null && client.followUpDate === null && client.sourceFreshness.caseUpdatedAt === null
    : client.riskReason !== null &&
      (CSM_ALLOWED_REASON_CODES[client.trafficLight] as readonly CsmReasonCode[]).includes(client.riskReason.code),
  { message: "Invalid assessment projection." }
);

const sourceStatusSchema = z.enum([
  "awaiting_setup", "configured", "healthy", "stale", "error", "unknown",
]);
const monitorStatusSchema = z.enum([
  "started", "succeeded", "partial", "failed", "pending", "unknown",
]);

function sourceSchema<T extends (typeof CSM_SOURCE_NAMES)[number]>(source: T) {
  return z.object({
    source: z.literal(source),
    status: sourceStatusSchema,
    lastSuccessAt: nullableTimestampSchema,
    ageSeconds: z.number().int().nonnegative().nullable(),
  }).strict().refine(
    row => (row.lastSuccessAt === null) === (row.ageSeconds === null),
    { message: "Invalid source freshness projection." }
  );
}

export const csmFeedSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: utcTimestampSchema,
  clients: z.array(clientSchema).max(200),
  nextCursor: z.string().nullable(),
  sources: z.tuple([
    sourceSchema("ghl_roster"),
    sourceSchema("ghl_surveys"),
    sourceSchema("checkin_monitor"),
    sourceSchema("trainerize"),
  ]),
  coverage: z.object({
    population: z.literal("active_current_clients"),
    pageConsistency: z.literal("non_atomic"),
    checkins: z.object({
      monitoringEnabled: z.boolean().nullable(),
      monitoringStartedAt: nullableTimestampSchema,
      weeklyEnabled: z.boolean().nullable(),
      anchoredBiweeklyEnabled: z.boolean().nullable(),
      monthlyPhaseCoverage: z.literal("not_verified"),
      latestRunStatus: monitorStatusSchema,
      latestRunFinishedAt: nullableTimestampSchema,
      exactCoveredWindow: z.null(),
      perClientCoverageVerified: z.null(),
      coveragePercent: z.null(),
    }).strict(),
    clientTracker: z.object({
      role: z.literal("reference_baseline"),
      ongoingSync: z.literal(false),
      baselineImportedAt: nullableTimestampSchema,
    }).strict(),
    trainerize: z.object({
      activityInformationalOnly: z.literal(true),
      messagesIncluded: z.literal(false),
    }).strict(),
  }).strict(),
}).strict();

export type CsmFeed = z.infer<typeof csmFeedSchema>;

function fixedReason(code: CsmReasonCode): NonNullable<CsmFeed["clients"][number]["riskReason"]> {
  // Validate the code/text pair as a discriminated union; neither can be raw input.
  return reasonSchema.parse({ code, text: CSM_REASON_TEXTS[code] });
}

function safeReason(code: unknown, risk: TrafficLight | null): CsmReasonCode {
  if (
    typeof code !== "string" ||
    !Object.prototype.hasOwnProperty.call(CSM_REASON_TEXTS, code)
  ) {
    return "DASHBOARD_REVIEW";
  }
  const knownCode = code as CsmReasonCode;
  return knownCode === "DASHBOARD_REVIEW" || reasonTrafficLights[knownCode] === risk
    ? knownCode
    : "DASHBOARD_REVIEW";
}

function clippedName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().slice(0, 320);
  return name || null;
}

function assignedCoach(row: CsmClientReadRow): CsmFeed["clients"][number]["assignedCoach"] {
  const label = clippedName(row.coachLabel);
  if (
    row.coachId === "ghl_unassigned_head_only" ||
    typeof row.coachId !== "string" ||
    !row.coachId.trim() ||
    !label
  ) {
    return { id: null, name: null, source: "UNASSIGNED" };
  }
  const source = row.coachOrigin === "client_tracker_baseline"
    ? "TRACKER_REFERENCE"
    // The current GHL normalizer persists contact_owner; owner is accepted
    // for an already-normalized scalar read. Neither grants membership.
    : row.ownerKind === "owner" || row.ownerKind === "contact_owner"
      ? "GHL_CONTACT_OWNER"
      : row.ownerKind === "custom_field"
        ? "GHL_CUSTOM_FIELD"
        : "UNKNOWN";
  return { id: row.coachId, name: label, source };
}

function selectedBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** Pure projection of prefiltered, selected rows. No source reads or scoring.
 * The caller owns eligibility, keyset pagination, and the returned cursor. */
export function buildCsmFeed(
  snapshot: CsmReadSnapshot,
  options: { limit: number; nextCursor: string | null; now: Date }
): CsmFeed {
  const generatedAt = safeCsmTimestamp(options.now, options.now);
  if (
    generatedAt === null ||
    !Number.isInteger(options.limit) ||
    options.limit < 1 ||
    options.limit > 200
  ) {
    throw new Error("CSM feed unavailable.");
  }
  const clients = snapshot.clientRows.slice(0, options.limit).map(row => {
    const hasCase = row.caseId !== null;
    // A case's schema requires a stored enum. Corrupt/missing risk fails closed;
    // it must not masquerade as the null (no assessment) client projection.
    const risk = hasCase ? riskLevelSchema.safeParse(row.riskLevel) : null;
    if (risk !== null && !risk.success) {
      throw new Error("CSM feed unavailable.");
    }
    const trafficLight = risk?.data ?? null;
    return {
      clientId: row.clientId,
      clientName: clippedName(row.clientName),
      assignedCoach: assignedCoach(row),
      trafficLight,
      riskReason: hasCase ? fixedReason(safeReason(row.safeReasonCode, trafficLight)) : null,
      followUpDate: hasCase ? normalizeTimestamp(row.followUpDue, options.now, true) : null,
      sourceFreshness: {
        rosterImportedAt: safeCsmTimestamp(row.rosterImportedAt, options.now),
        caseUpdatedAt: hasCase ? safeCsmTimestamp(row.caseUpdatedAt, options.now) : null,
      },
    };
  });
  const sources = CSM_SOURCE_NAMES.map(source => {
    const stored = snapshot.sourceRows.find(row => row.source === source);
    const status = sourceStatusSchema.safeParse(stored?.status);
    const lastSuccessAt = safeCsmTimestamp(stored?.lastSuccessAt, options.now);
    return {
      source,
      status: status.success ? status.data : "unknown",
      lastSuccessAt,
      ageSeconds: lastSuccessAt === null
        ? null
        : Math.floor((options.now.getTime() - Date.parse(lastSuccessAt)) / 1000),
    };
  });
  const runStatus = monitorStatusSchema.safeParse(snapshot.monitorRun?.status);
  const settings = snapshot.settings;
  const candidate = {
    schemaVersion: 1,
    generatedAt,
    clients,
    nextCursor: options.nextCursor,
    sources,
    coverage: {
      population: "active_current_clients",
      pageConsistency: "non_atomic",
      checkins: {
        monitoringEnabled: selectedBoolean(settings.monitoringEnabled),
        monitoringStartedAt: safeCsmTimestamp(settings.monitoringStartedAt, options.now),
        weeklyEnabled: selectedBoolean(settings.weeklyEnabled),
        anchoredBiweeklyEnabled: selectedBoolean(settings.biweeklyEnabled),
        monthlyPhaseCoverage: "not_verified",
        latestRunStatus: runStatus.success ? runStatus.data : "unknown",
        latestRunFinishedAt: safeCsmTimestamp(snapshot.monitorRun?.finishedAt, options.now),
        exactCoveredWindow: null,
        perClientCoverageVerified: null,
        coveragePercent: null,
      },
      clientTracker: {
        role: "reference_baseline",
        ongoingSync: false,
        baselineImportedAt: safeCsmTimestamp(settings.trackerImportedAt, options.now),
      },
      trainerize: {
        activityInformationalOnly: true,
        messagesIncluded: false,
      },
    },
  };
  const result = csmFeedSchema.safeParse(candidate);
  if (!result.success) throw new Error("CSM feed unavailable.");
  return result.data;
}
