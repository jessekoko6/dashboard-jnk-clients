import {
  datetime,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  tinyint,
  uniqueIndex,
  varchar,
  date,
} from "drizzle-orm/mysql-core";

export const users = mysqlTable("users", {
  id: int("id").primaryKey().autoincrement(),
  openId: varchar("open_id", { length: 255 }).notNull(),
  email: varchar("email", { length: 255 }).notNull(),
  name: varchar("name", { length: 255 }),
  avatarUrl: text("avatar_url"),
  lastSignedIn: datetime("last_signed_in"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
});

export const memberships = mysqlTable("retention_memberships", {
  id: int("id").primaryKey().autoincrement(),
  email: varchar("email", { length: 255 }).notNull(),
  role: mysqlEnum("role", ["head_coach", "coach"]).notNull().default("coach"),
  active: tinyint("active").notNull().default(1),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
});

export const clients = mysqlTable(
  "clients",
  {
    id: int("id").primaryKey().autoincrement(),
    ghlContactId: varchar("ghl_contact_id", { length: 64 }),
    trainerizeUserId: varchar("trainerize_user_id", { length: 64 }),
    firstName: varchar("first_name", { length: 120 }).notNull().default(""),
    lastName: varchar("last_name", { length: 120 }).notNull().default(""),
    email: varchar("email", { length: 255 }),
    phone: varchar("phone", { length: 64 }),
    status: varchar("status", { length: 32 }).notNull().default("active"),
    coachName: varchar("coach_name", { length: 255 }),
    programName: varchar("program_name", { length: 255 }),
    startedOn: date("started_on"),
    endsOn: date("ends_on"),
    tags: json("tags").$type<string[]>(),
    customFields: json("custom_fields").$type<Record<string, unknown>>(),
    riskLevel: mysqlEnum("risk_level", ["clear", "watch", "at_risk"]).notNull().default("clear"),
    riskSummary: varchar("risk_summary", { length: 500 }),
    lastCheckInAt: datetime("last_check_in_at"),
    lastActivityAt: datetime("last_activity_at"),
    lastMessageAt: datetime("last_message_at"),
    rosterSyncedAt: datetime("roster_synced_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
  },
  (table) => ({
    ghl: uniqueIndex("clients_ghl").on(table.ghlContactId),
    tz: uniqueIndex("clients_tz").on(table.trainerizeUserId),
  }),
);

export const cycles = mysqlTable("check_in_cycles", {
  id: int("id").primaryKey().autoincrement(),
  clientId: int("client_id").notNull(),
  cycleDate: date("cycle_date").notNull(),
  cycleKey: varchar("cycle_key", { length: 160 }).notNull(),
  openedAt: datetime("opened_at").notNull(),
  dueAt: datetime("due_at").notNull(),
  status: mysqlEnum("status", ["open", "completed", "missed"]).notNull().default("open"),
  source: varchar("source", { length: 32 }),
  eventId: varchar("event_id", { length: 191 }),
  completedAt: datetime("completed_at"),
  missedAt: datetime("missed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
});

export const cases = mysqlTable("risk_cases", {
  id: int("id").primaryKey().autoincrement(),
  clientId: int("client_id").notNull(),
  status: mysqlEnum("status", ["open", "watching", "resolved"]).notNull().default("open"),
  severity: mysqlEnum("severity", ["watch", "at_risk"]).notNull().default("watch"),
  reason: varchar("reason", { length: 500 }).notNull(),
  signals: json("signals").$type<string[]>(),
  openedAt: datetime("opened_at").notNull(),
  resolvedAt: datetime("resolved_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
});

export const tasks = mysqlTable("follow_up_tasks", {
  id: int("id").primaryKey().autoincrement(),
  clientId: int("client_id").notNull(),
  caseId: int("case_id"),
  assigneeEmail: varchar("assignee_email", { length: 255 }),
  title: varchar("title", { length: 255 }).notNull(),
  notes: text("notes"),
  dueAt: datetime("due_at"),
  status: mysqlEnum("status", ["open", "done", "snoozed"]).notNull().default("open"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
});

export const insights = mysqlTable("check_in_insights", {
  id: int("id").primaryKey().autoincrement(),
  clientId: int("client_id").notNull(),
  cycleId: int("cycle_id"),
  kind: varchar("kind", { length: 32 }).notNull(),
  body: text("body").notNull(),
  model: varchar("model", { length: 64 }),
  degraded: tinyint("degraded").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const drafts = mysqlTable("message_drafts", {
  id: int("id").primaryKey().autoincrement(),
  clientId: int("client_id").notNull(),
  taskId: int("task_id"),
  body: text("body").notNull(),
  status: mysqlEnum("status", ["draft", "copied", "discarded"]).notNull().default("draft"),
  model: varchar("model", { length: 64 }),
  degraded: tinyint("degraded").notNull().default(0),
  createdBy: varchar("created_by", { length: 255 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow().onUpdateNow(),
});

export const messages = mysqlTable("trainerize_messages", {
  id: int("id").primaryKey().autoincrement(),
  externalMessageId: varchar("external_message_id", { length: 64 }).notNull(),
  threadId: varchar("thread_id", { length: 64 }),
  clientId: int("client_id"),
  trainerizeUserId: varchar("trainerize_user_id", { length: 64 }),
  direction: varchar("direction", { length: 16 }).notNull().default("in"),
  body: text("body"),
  fromName: varchar("from_name", { length: 255 }),
  receivedAt: datetime("received_at"),
  raw: json("raw"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const activity = mysqlTable("activity_snapshots", {
  id: int("id").primaryKey().autoincrement(),
  clientId: int("client_id").notNull(),
  snapshotDate: date("snapshot_date").notNull(),
  workoutsCompleted: int("workouts_completed").notNull().default(0),
  lastWorkoutAt: datetime("last_workout_at"),
  raw: json("raw"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const syncRuns = mysqlTable("sync_runs", {
  id: int("id").primaryKey().autoincrement(),
  jobName: varchar("job_name", { length: 64 }).notNull(),
  status: mysqlEnum("status", ["running", "ok", "skipped", "error"]).notNull(),
  detail: text("detail"),
  startedAt: datetime("started_at").notNull(),
  finishedAt: datetime("finished_at"),
});

export const webhookEvents = mysqlTable("webhook_events", {
  id: int("id").primaryKey().autoincrement(),
  source: varchar("source", { length: 32 }).notNull(),
  eventId: varchar("event_id", { length: 191 }).notNull(),
  payload: json("payload"),
  receivedAt: timestamp("received_at").notNull().defaultNow(),
});
