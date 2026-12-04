import {
  boolean,
  foreignKey,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import { sql } from "drizzle-orm";

/**
 * Core user table backing Google sign-in. This table is intentionally
 * preserved; application roles below are independent approval records.
 */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/** Approved staff mapping. A user is linked only after a verified OAuth email match. */
export const retentionMemberships = mysqlTable(
  "retention_memberships",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    userId: int("userId").references(() => users.id, { onDelete: "set null" }),
    email: varchar("email", { length: 320 }).notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    role: mysqlEnum("role", ["head_coach", "coach", "pending"])
      .notNull()
      .default("pending"),
    /** Coach identifier approved for source/client assignment; heads need not be assigned one. */
    coachId: varchar("coachId", { length: 128 }),
    approvedAt: timestamp("approvedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_memberships_email_unique").on(table.email),
    uniqueIndex("retention_memberships_user_unique").on(table.userId),
    uniqueIndex("retention_memberships_coach_unique").on(table.coachId),
  ]
);

/**
 * Authoritative source-owner labels are mapped to stable opaque coach IDs.
 * This table does not authorize a login: a later approved membership must
 * explicitly bind its coachId to one of these source-owned IDs.
 */
export const retentionSourceOwnerMappings = mysqlTable(
  "retention_source_owner_mappings",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    source: varchar("source", { length: 64 }).notNull(),
    sourceOwnerKey: varchar("sourceOwnerKey", { length: 191 }).notNull(),
    sourceOwnerLabel: varchar("sourceOwnerLabel", { length: 320 }).notNull(),
    coachId: varchar("coachId", { length: 128 }).notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_source_owner_source_key_unique").on(
      table.source,
      table.sourceOwnerKey
    ),
    uniqueIndex("retention_source_owner_source_coach_unique").on(
      table.source,
      table.coachId
    ),
  ]
);

/** A live client is created only from a trusted, assigned source identity. */
export const retentionClients = mysqlTable(
  "retention_clients",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    displayName: varchar("displayName", { length: 320 }).notNull(),
    email: varchar("email", { length: 320 }),
    coachId: varchar("coachId", { length: 128 }).notNull(),
    cadence: mysqlEnum("cadence", ["weekly", "biweekly", "monthly", "unknown"])
      .notNull()
      .default("unknown"),
    eligibility: mysqlEnum("eligibility", [
      "active",
      "paused",
      "cancelled",
      "completed",
      "unknown",
    ])
      .notNull()
      .default("unknown"),
    startDate: timestamp("startDate"),
    endDate: timestamp("endDate"),
    sourceSnapshot: json("sourceSnapshot"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [index("retention_clients_coach_idx").on(table.coachId)]
);

/** External source identities are normalized rather than stored in one client column. */
export const retentionClientSourceIds = mysqlTable(
  "retention_client_source_ids",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    source: varchar("source", { length: 64 }).notNull(),
    externalId: varchar("externalId", { length: 191 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("retention_client_source_ids_source_external_unique").on(
      table.source,
      table.externalId
    ),
    index("retention_client_source_ids_client_idx").on(table.clientId),
  ]
);

/** Scheduled and observed check-in cycles. dueAt is never inferred from tag cleanup. */
export const retentionCheckinCycles = mysqlTable(
  "retention_checkin_cycles",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    /** Stable source cycle ID when supplied; cycleKey is always populated for dedupe. */
    sourceCycleId: varchar("sourceCycleId", { length: 191 }),
    cycleKey: varchar("cycleKey", { length: 255 }).notNull(),
    dueAt: timestamp("dueAt").notNull(),
    openedAt: timestamp("openedAt").notNull(),
    status: mysqlEnum("status", ["scheduled", "completed", "missed", "late", "unknown"])
      .notNull()
      .default("scheduled"),
    submittedAt: timestamp("submittedAt"),
    submittedTimestampKnown: boolean("submittedTimestampKnown").notNull().default(false),
    cadence: mysqlEnum("cadence", ["weekly", "biweekly", "monthly", "unknown"])
      .notNull()
      .default("unknown"),
    expectedSurveyId: varchar("expectedSurveyId", { length: 64 }),
    source: varchar("source", { length: 64 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_checkin_cycles_client_key_unique").on(
      table.clientId,
      table.cycleKey
    ),
    index("retention_checkin_cycles_client_due_idx").on(table.clientId, table.dueAt),
  ]
);

/** Immutable receiver history. Event ID and semantic outcome keys make retries idempotent. */
export const retentionSourceEvents = mysqlTable(
  "retention_source_events",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    source: varchar("source", { length: 64 }).notNull(),
    eventId: varchar("eventId", { length: 191 }),
    eventKind: mysqlEnum("eventKind", [
      "client_updated",
      "cycle_opened",
      "checkin_completed",
      "checkin_missed",
      "survey_submitted",
    ]).notNull(),
    semanticKey: varchar("semanticKey", { length: 255 }).notNull(),
    clientId: varchar("clientId", { length: 40 }).references(() => retentionClients.id, {
      onDelete: "set null",
    }),
    cycleId: varchar("cycleId", { length: 40 }).references(
      () => retentionCheckinCycles.id,
      { onDelete: "set null" }
    ),
    occurredAt: timestamp("occurredAt").notNull(),
    payload: json("payload").notNull(),
    receivedAt: timestamp("receivedAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("retention_source_events_event_id_unique").on(table.eventId),
    uniqueIndex("retention_source_events_semantic_unique").on(
      table.source,
      table.eventKind,
      table.semanticKey
    ),
    index("retention_source_events_client_idx").on(table.clientId),
  ]
);

/** Minimal dated, user-visible evidence; source events remain the immutable raw record. */
export const retentionEvidence = mysqlTable(
  "retention_evidence",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    caseId: varchar("caseId", { length: 40 }),
    sourceEventId: varchar("sourceEventId", { length: 40 }).references(
      () => retentionSourceEvents.id,
      { onDelete: "set null" }
    ),
    at: timestamp("at").notNull(),
    type: varchar("type", { length: 80 }).notNull(),
    summary: text("summary").notNull(),
    source: varchar("source", { length: 80 }).notNull(),
    confirmed: boolean("confirmed").notNull().default(false),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("retention_evidence_source_event_unique").on(table.sourceEventId),
    index("retention_evidence_case_at_idx").on(table.caseId, table.at),
    index("retention_evidence_client_at_idx").on(table.clientId, table.at),
  ]
);

/** Exactly one current assessment case per client. Evidence/interventions retain the history. */
export const retentionCases = mysqlTable(
  "retention_cases",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    coachId: varchar("coachId", { length: 128 }).notNull(),
    riskLevel: mysqlEnum("riskLevel", ["GREEN", "YELLOW", "RED", "INSUFFICIENT DATA"])
      .notNull(),
    status: mysqlEnum("status", [
      "Newly flagged",
      "Outreach required",
      "Awaiting response",
      "Follow-up required",
      "Improving",
      "Resolved",
      "Escalated",
    ]).notNull(),
    reason: text("reason").notNull(),
    recommendedAction: text("recommendedAction").notNull(),
    barrier: varchar("barrier", { length: 500 }).notNull().default("Unknown"),
    confidence: mysqlEnum("confidence", ["High", "Medium", "Low"]).notNull(),
    pattern: mysqlEnum("pattern", ["isolated", "repeated", "worsening", "resolved", "unknown"])
      .notNull(),
    flaggedAt: timestamp("flaggedAt").notNull(),
    followUpDue: timestamp("followUpDue"),
    startDate: timestamp("startDate"),
    endDate: timestamp("endDate"),
    cadence: mysqlEnum("cadence", ["weekly", "biweekly", "monthly", "unknown"])
      .notNull()
      .default("unknown"),
    consecutiveMisses: int("consecutiveMisses").notNull().default(0),
    escalationRequired: boolean("escalationRequired").notNull().default(false),
    confirmedIntent: text("confirmedIntent"),
    suggestedMessage: text("suggestedMessage"),
    assessmentSource: mysqlEnum("assessmentSource", [
      "rules",
      "AI-assisted",
      "coach-confirmed",
    ])
      .notNull()
      .default("rules"),
    requestedSpace: boolean("requestedSpace").notNull().default(false),
    profileUrl: varchar("profileUrl", { length: 1024 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_cases_client_unique").on(table.clientId),
    index("retention_cases_coach_risk_idx").on(table.coachId, table.riskLevel),
    index("retention_cases_followup_idx").on(table.followUpDue),
  ]
);

export const retentionInterventions = mysqlTable(
  "retention_interventions",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    caseId: varchar("caseId", { length: 40 })
      .notNull()
      .references(() => retentionCases.id, { onDelete: "cascade" }),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    at: timestamp("at").notNull(),
    kind: varchar("kind", { length: 80 }).notNull(),
    note: text("note").notNull(),
    author: varchar("author", { length: 160 }).notNull(),
    outcome: varchar("outcome", { length: 120 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("retention_interventions_case_at_idx").on(table.caseId, table.at)]
);

export const retentionOutcomes = mysqlTable(
  "retention_outcomes",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    caseId: varchar("caseId", { length: 40 })
      .notNull()
      .references(() => retentionCases.id, { onDelete: "cascade" }),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 80 }).notNull(),
    note: text("note"),
    confirmed: boolean("confirmed").notNull().default(true),
    occurredAt: timestamp("occurredAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("retention_outcomes_case_kind_idx").on(table.caseId, table.kind)]
);

/** Tasks are internal work items only; this app never dispatches a client message. */
export const retentionFollowUpTasks = mysqlTable(
  "retention_followup_tasks",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    caseId: varchar("caseId", { length: 40 })
      .notNull()
      .references(() => retentionCases.id, { onDelete: "cascade" }),
    stage: mysqlEnum("stage", ["initial", "follow_up", "final_follow_up", "head_review"])
      .notNull(),
    dueAt: timestamp("dueAt").notNull(),
    title: varchar("title", { length: 320 }).notNull(),
    state: mysqlEnum("state", ["open", "done", "cancelled"])
      .notNull()
      .default("open"),
    completedAt: timestamp("completedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_followup_tasks_case_stage_unique").on(table.caseId, table.stage),
    index("retention_followup_tasks_state_due_idx").on(table.state, table.dueAt),
  ]
);

export const retentionSourceHealth = mysqlTable(
  "retention_source_health",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    source: varchar("source", { length: 64 }).notNull(),
    status: mysqlEnum("status", [
      "awaiting_setup",
      "configured",
      "healthy",
      "stale",
      "error",
    ]).notNull(),
    lastSuccessAt: timestamp("lastSuccessAt"),
    description: text("description").notNull(),
    lastError: text("lastError"),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [uniqueIndex("retention_source_health_source_unique").on(table.source)]
);

export const retentionSyncRuns = mysqlTable(
  "retention_sync_runs",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    source: varchar("source", { length: 64 }).notNull(),
    runKind: varchar("runKind", { length: 80 }).notNull(),
    status: mysqlEnum("status", ["started", "succeeded", "partial", "failed", "pending"])
      .notNull(),
    startedAt: timestamp("startedAt").notNull(),
    finishedAt: timestamp("finishedAt"),
    recordsRead: int("recordsRead").notNull().default(0),
    safeDetail: text("safeDetail"),
  },
  table => [index("retention_sync_runs_source_started_idx").on(table.source, table.startedAt)]
);

/**
 * Informational read-only Trainerize aggregates for already matched live
 * clients. Raw roster/calendar response data, notes, body stats, and details
 * are intentionally not retained.
 */
export const retentionActivityAggregates = mysqlTable(
  "retention_activity_aggregates",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    source: varchar("source", { length: 64 }).notNull(),
    periodStart: varchar("periodStart", { length: 10 }).notNull(),
    periodEnd: varchar("periodEnd", { length: 10 }).notNull(),
    trackedWorkouts: int("trackedWorkouts").notNull().default(0),
    pastScheduledWorkouts: int("pastScheduledWorkouts").notNull().default(0),
    trackedCardio: int("trackedCardio").notNull().default(0),
    pastScheduledCardio: int("pastScheduledCardio").notNull().default(0),
    habitsTracked: int("habitsTracked"),
    habitsPastScheduled: int("habitsPastScheduled"),
    habitsSeen: boolean("habitsSeen").notNull().default(false),
    nutritionLoggedDays: int("nutritionLoggedDays"),
    nutritionSeen: boolean("nutritionSeen").notNull().default(false),
    programName: varchar("programName", { length: 160 }),
    programStart: varchar("programStart", { length: 10 }),
    programEnd: varchar("programEnd", { length: 10 }),
    habitWindowStart: varchar("habitWindowStart", { length: 10 }),
    habitWindowEnd: varchar("habitWindowEnd", { length: 10 }),
    observedAt: timestamp("observedAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_activity_aggregates_client_period_unique").on(
      table.clientId,
      table.source,
      table.periodStart,
      table.periodEnd
    ),
    index("retention_activity_aggregates_client_observed_idx").on(table.clientId, table.observedAt),
  ]
);

/**
 * Check-in insight submissions retain only processing metadata and the source
 * submission ID for replay-safe dedupe. Exact allowlisted written responses
 * are stored separately for strict Head Coach-only theme evidence; GHL contact
 * IDs, identity fields, full payloads, and classifier prompts are never kept.
 */
export const retentionCheckinInsightSubmissions = mysqlTable(
  "retention_checkin_insight_submissions",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    sourceSubmissionId: varchar("sourceSubmissionId", { length: 191 }).notNull(),
    clientId: varchar("clientId", { length: 40 }).references(
      () => retentionClients.id,
      { onDelete: "set null" }
    ),
    surveyId: varchar("surveyId", { length: 64 }).notNull(),
    submittedAt: timestamp("submittedAt").notNull(),
    status: mysqlEnum("status", [
      "pending",
      "classifying",
      "classified",
      "no_eligible_text",
      "retryable_error",
    ])
      .notNull()
      .default("pending"),
    attemptCount: int("attemptCount").notNull().default(0),
    lastAttemptAt: timestamp("lastAttemptAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_checkin_insight_submission_source_unique").on(
      table.sourceSubmissionId
    ),
    index("retention_checkin_insight_submission_at_idx").on(table.submittedAt),
    index("retention_checkin_insight_submission_status_idx").on(table.status),
  ]
);

/**
 * Exact values from the seven approved written prompts only. These rows are
 * never a general survey archive and may be materialized only for an
 * authorized live Head Coach theme-card response association.
 */
export const retentionCheckinInsightResponses = mysqlTable(
  "retention_checkin_insight_responses",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    submissionId: varchar("submissionId", { length: 40 })
      .notNull()
      .references(() => retentionCheckinInsightSubmissions.id, {
        onDelete: "cascade",
      }),
    promptKey: varchar("promptKey", { length: 191 }).notNull(),
    responseText: text("responseText").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("retention_checkin_insight_response_submission_prompt_unique").on(
      table.submissionId,
      table.promptKey
    ),
  ]
);

/**
 * One durable theme per upstream submission/theme makes source replays and LLM
 * retries idempotent. `promptKeys` may contain only the seven server allowlist
 * keys and is never sent to the browser; the API returns fixed prompt labels.
 */
export const retentionCheckinInsightThemes = mysqlTable(
  "retention_checkin_insight_themes",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    submissionId: varchar("submissionId", { length: 40 })
      .notNull()
      .references(() => retentionCheckinInsightSubmissions.id, {
        onDelete: "cascade",
      }),
    lens: mysqlEnum("lens", ["concern", "working"]).notNull(),
    theme: varchar("theme", { length: 80 }).notNull(),
    promptKeys: json("promptKeys").notNull(),
    confidence: mysqlEnum("confidence", ["High", "Medium", "Low"]).notNull(),
    excerpt: varchar("excerpt", { length: 260 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("retention_checkin_insight_theme_submission_theme_unique").on(
      table.submissionId,
      table.theme
    ),
    index("retention_checkin_insight_theme_lens_theme_idx").on(
      table.lens,
      table.theme
    ),
  ]
);

/** Stored platform task IDs are the only accepted scheduler identities. */
export const retentionScheduleTasks = mysqlTable(
  "retention_schedule_tasks",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    taskUid: varchar("taskUid", { length: 191 }).notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    kind: varchar("kind", { length: 80 }).notNull(),
    active: boolean("active").notNull().default(true),
    lastRunAt: timestamp("lastRunAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_schedule_tasks_uid_unique").on(table.taskUid),
    uniqueIndex("retention_schedule_tasks_name_unique").on(table.name),
  ]
);

/**
 * Active GHL webhook secrets are stored only as SHA-256 digests. The raw value
 * is returned exactly once by the authenticated Head Coach provisioning flow.
 */
export const retentionWebhookKeys = mysqlTable(
  "retention_webhook_keys",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    digest: varchar("digest", { length: 64 }).notNull(),
    label: varchar("label", { length: 160 }).notNull(),
    issuedByMembershipId: varchar("issuedByMembershipId", { length: 40 }).references(
      () => retentionMemberships.id,
      { onDelete: "set null" }
    ),
    issuedAt: timestamp("issuedAt").defaultNow().notNull(),
    revokedAt: timestamp("revokedAt"),
    revokedByMembershipId: varchar("revokedByMembershipId", { length: 40 }).references(
      () => retentionMemberships.id,
      { onDelete: "set null" }
    ),
    lastUsedAt: timestamp("lastUsedAt"),
  },
  table => [
    uniqueIndex("retention_webhook_keys_digest_unique").on(table.digest),
    index("retention_webhook_keys_active_idx").on(table.revokedAt),
  ]
);

/** Small durable configuration values such as monitoring baseline; secrets are never stored here. */
export const retentionSettings = mysqlTable(
  "retention_settings",
  {
    key: varchar("key", { length: 160 }).primaryKey(),
    value: json("value").notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  }
);

/** Dedicated Trainerize receiver keys; never shared with the GHL webhook store. */
export const retentionTrainerizeMessageKeys = mysqlTable(
  "retention_trainerize_message_keys",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    groupId: varchar("groupId", { length: 191 }).notNull(),
    /** Nullable unique slot prevents concurrent provisioning/replacement for a group. */
    activeGroupId: varchar("activeGroupId", { length: 191 }),
    digest: varchar("digest", { length: 64 }).notNull(),
    issuedByMembershipId: varchar("issuedByMembershipId", { length: 40 }),
    issuedAt: timestamp("issuedAt", { fsp: 3 }).default(sql`CURRENT_TIMESTAMP(3)`).notNull(),
    revokedAt: timestamp("revokedAt", { fsp: 3 }),
    revokedByMembershipId: varchar("revokedByMembershipId", { length: 40 }),
    lastAuthenticatedAt: timestamp("lastAuthenticatedAt", { fsp: 3 }),
  },
  table => [
    uniqueIndex("tr_message_key_digest_unique").on(table.digest),
    uniqueIndex("tr_message_key_active_group_unique").on(table.activeGroupId),
    index("tr_message_key_group_idx").on(table.groupId),
    foreignKey({ name: "tr_msg_key_issuer_fk", columns: [table.issuedByMembershipId], foreignColumns: [retentionMemberships.id] }).onDelete("set null"),
    foreignKey({ name: "tr_msg_key_revoker_fk", columns: [table.revokedByMembershipId], foreignColumns: [retentionMemberships.id] }).onDelete("set null"),
  ]
);

/** Receipt/worker metadata only. Never store incoming webhook content or identity labels. */
export const retentionTrainerizeMessageReceipts = mysqlTable(
  "retention_trainerize_message_receipts",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    groupId: varchar("groupId", { length: 191 }).notNull(),
    /** Safe positive integer IDs are canonical decimal strings, not 32-bit SQL ints. */
    messageId: varchar("messageId", { length: 20 }).notNull(),
    threadId: varchar("threadId", { length: 20 }).notNull(),
    senderId: varchar("senderId", { length: 20 }).notNull(),
    recipientId: varchar("recipientId", { length: 20 }).notNull(),
    keyId: varchar("keyId", { length: 40 }).notNull(),
    receivedAt: timestamp("receivedAt", { fsp: 3 }).notNull(),
    status: mysqlEnum("status", [
      "queued", "processing", "retry", "processed", "ignored", "needs_review", "failed",
    ]).notNull().default("queued"),
    attemptCount: int("attemptCount").notNull().default(0),
    nextAttemptAt: timestamp("nextAttemptAt", { fsp: 3 }).notNull(),
    leaseToken: varchar("leaseToken", { length: 40 }),
    leaseExpiresAt: timestamp("leaseExpiresAt", { fsp: 3 }),
    processedAt: timestamp("processedAt", { fsp: 3 }),
  },
  table => [
    uniqueIndex("tr_message_receipt_group_message_unique").on(table.groupId, table.messageId),
    index("tr_message_receipt_due_idx").on(table.status, table.nextAttemptAt),
    index("tr_message_receipt_received_idx").on(table.receivedAt, table.id),
    index("tr_message_receipt_key_idx").on(table.keyId),
    foreignKey({ name: "tr_msg_receipt_key_fk", columns: [table.keyId], foreignColumns: [retentionTrainerizeMessageKeys.id] }).onDelete("restrict"),
  ]
);

/** Only provider-verified, client-authored direct text; Head Coach-only materialization. */
export const retentionTrainerizeMessageTexts = mysqlTable(
  "retention_trainerize_message_texts",
  {
    receiptId: varchar("receiptId", { length: 40 }).primaryKey(),
    clientId: varchar("clientId", { length: 40 }).notNull(),
    messageAt: timestamp("messageAt", { fsp: 3 }),
    text: text("text").notNull(),
  },
  table => [
    index("tr_message_text_client_idx").on(table.clientId),
    foreignKey({ name: "tr_msg_text_receipt_fk", columns: [table.receiptId], foreignColumns: [retentionTrainerizeMessageReceipts.id] }).onDelete("cascade"),
    foreignKey({ name: "tr_msg_text_client_fk", columns: [table.clientId], foreignColumns: [retentionClients.id] }).onDelete("cascade"),
  ]
);

/**
 * One row per active client per held allowlisted call.
 * No participant payload, email, or recording is stored.
 */
export const retentionZoomAttendance = mysqlTable(
  "retention_zoom_attendance",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    meetingId: varchar("meetingId", { length: 16 }).notNull(),
    callDate: varchar("callDate", { length: 10 }).notNull(),
    attended: mysqlEnum("attended", ["yes", "no", "unknown"]).notNull(),
    sourceSyncedAt: timestamp("sourceSyncedAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    uniqueIndex("retention_zoom_attendance_client_call_unique").on(
      table.clientId,
      table.meetingId,
      table.callDate
    ),
    index("retention_zoom_attendance_call_idx").on(table.callDate),
  ]
);

/** Coach-entered outreach. This is not a client message. */
export const retentionOutreachNotes = mysqlTable(
  "retention_outreach_notes",
  {
    id: varchar("id", { length: 40 }).primaryKey(),
    clientId: varchar("clientId", { length: 40 })
      .notNull()
      .references(() => retentionClients.id, { onDelete: "cascade" }),
    authorName: varchar("authorName", { length: 160 }).notNull(),
    notedAt: timestamp("notedAt").notNull(),
    note: varchar("note", { length: 500 }).notNull(),
    followUpDue: timestamp("followUpDue"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("retention_outreach_notes_client_idx").on(table.clientId, table.notedAt)]
);
