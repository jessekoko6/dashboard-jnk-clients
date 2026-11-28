import { and, eq, isNotNull, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  retentionActivityAggregates,
  retentionClientSourceIds,
  retentionClients,
  retentionSyncRuns,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { ENV } from "../_core/env";
import { safeErrorDetail } from "../retention/security";
import { setSourceHealth } from "../retention/service";

const TRAINERIZE_BASE = "https://api.trainerize.com/v03";
const MAX_MATCHED_CALENDARS_PER_SYNC = 5;
const PERIOD_DAYS = 14;

const rosterSchema = z.object({
  users: z.array(z.object({
    id: z.union([z.number(), z.string()]),
    email: z.string().email().nullable().optional(),
    status: z.string().optional(),
  })).max(500),
  total: z.number().int().nonnegative().optional(),
});

const calendarSchema = z.object({
  calendar: z.array(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    items: z.array(z.object({ type: z.string(), status: z.string() })).max(500),
  })).max(32),
});

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;

function requireDb(db: Database | null): Database {
  if (!db) throw new Error("Database is unavailable");
  return db;
}

function day(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function calendarRange(now: Date): { start: string; end: string } {
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - PERIOD_DAYS);
  return { start: day(start), end: day(now) };
}

async function trainerizePost(path: string, payload: Record<string, unknown>): Promise<unknown> {
  if (!ENV.trainerizeApiToken || !ENV.trainerizeGroupId) {
    throw new Error("Trainerize credentials are not configured.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const credential = Buffer.from(`${ENV.trainerizeGroupId}:${ENV.trainerizeApiToken}`, "utf8").toString("base64");
    const response = await fetch(`${TRAINERIZE_BASE}${path}`, {
      method: "POST",
      headers: {
        authorization: `Basic ${credential}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Trainerize request failed with HTTP ${response.status}.`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function aggregateCalendar(calendar: z.infer<typeof calendarSchema>, today: string) {
  let trackedWorkouts = 0;
  let pastScheduledWorkouts = 0;
  let trackedCardio = 0;
  let pastScheduledCardio = 0;
  for (const dateGroup of calendar.calendar) {
    for (const item of dateGroup.items) {
      const workout = item.type.startsWith("workout");
      const cardio = item.type === "cardio";
      if (!workout && !cardio) continue;
      if (item.status === "tracked") {
        if (workout) trackedWorkouts += 1;
        if (cardio) trackedCardio += 1;
      }
      if (item.status === "scheduled" && dateGroup.date < today) {
        if (workout) pastScheduledWorkouts += 1;
        if (cardio) pastScheduledCardio += 1;
      }
    }
  }
  return { trackedWorkouts, pastScheduledWorkouts, trackedCardio, pastScheduledCardio };
}

async function upsertClientSourceId(db: Database, clientId: string, trainerizeId: string): Promise<void> {
  const existing = await db
    .select({ id: retentionClientSourceIds.id })
    .from(retentionClientSourceIds)
    .where(and(eq(retentionClientSourceIds.source, "trainerize"), eq(retentionClientSourceIds.externalId, trainerizeId)))
    .limit(1);
  if (existing[0]) return;
  try {
    await db.insert(retentionClientSourceIds).values({ id: randomUUID(), clientId, source: "trainerize", externalId: trainerizeId });
  } catch (error) {
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
  }
}

async function upsertAggregate(
  db: Database,
  values: {
    clientId: string; periodStart: string; periodEnd: string; trackedWorkouts: number;
    pastScheduledWorkouts: number; trackedCardio: number; pastScheduledCardio: number; observedAt: Date;
  }
): Promise<void> {
  const existing = await db
    .select({ id: retentionActivityAggregates.id })
    .from(retentionActivityAggregates)
    .where(and(
      eq(retentionActivityAggregates.clientId, values.clientId),
      eq(retentionActivityAggregates.source, "trainerize"),
      eq(retentionActivityAggregates.periodStart, values.periodStart),
      eq(retentionActivityAggregates.periodEnd, values.periodEnd),
    ))
    .limit(1);
  const patch = {
    trackedWorkouts: values.trackedWorkouts,
    pastScheduledWorkouts: values.pastScheduledWorkouts,
    trackedCardio: values.trackedCardio,
    pastScheduledCardio: values.pastScheduledCardio,
    observedAt: values.observedAt,
  };
  if (existing[0]) {
    await db.update(retentionActivityAggregates).set(patch).where(eq(retentionActivityAggregates.id, existing[0].id));
  } else {
    await db.insert(retentionActivityAggregates).values({ id: randomUUID(), source: "trainerize", ...values });
  }
}

/**
 * Explicit Head Coach action. Uses only independently verified POST read
 * endpoints, stores no raw roster/calendar data, and never changes client risk.
 */
export async function syncTrainerizeReadOnly(): Promise<{
  status: "healthy" | "partial" | "awaiting_setup" | "error";
  rosterUsers: number;
  matchedClients: number;
  aggregatedClients: number;
  activityScope: string;
}> {
  const db = requireDb(await getDb());
  if (!ENV.trainerizeApiToken || !ENV.trainerizeGroupId) {
    await setSourceHealth(db, "trainerize", "awaiting_setup", "Trainerize credentials are awaiting protected runtime configuration.");
    return { status: "awaiting_setup", rosterUsers: 0, matchedClients: 0, aggregatedClients: 0, activityScope: "No roster/calendar read was attempted." };
  }

  const startedAt = new Date();
  const runId = randomUUID();
  await db.insert(retentionSyncRuns).values({ id: runId, source: "trainerize", runKind: "roster_calendar_activity", status: "started", startedAt, recordsRead: 0 });
  try {
    // Trainerize has returned the full roster even with count=1; response size is validated and never relied on as a limit.
    const roster = rosterSchema.parse(await trainerizePost("/user/getClientList", { view: "allActive", sort: "name", start: 0, count: 1 }));
    const liveClients = await db
      .select()
      .from(retentionClients)
      .where(and(eq(retentionClients.eligibility, "active"), isNotNull(retentionClients.email)));
    const clientsByEmail = new Map(liveClients.map(client => [client.email!.trim().toLowerCase(), client]));
    const matches = roster.users.flatMap(user => {
      const email = user.email?.trim().toLowerCase();
      const client = email ? clientsByEmail.get(email) : undefined;
      return client ? [{ client, trainerizeId: String(user.id) }] : [];
    });
    // Rotate bounded reads: repeated runs must not permanently cover only the first twenty.
    const previous = matches.length ? await db.select({ clientId: retentionActivityAggregates.clientId, latestAt: sql<string | null>`max(${retentionActivityAggregates.observedAt})` }).from(retentionActivityAggregates).where(inArray(retentionActivityAggregates.clientId, matches.map(match => match.client.id))).groupBy(retentionActivityAggregates.clientId) : [];
    const observed = new Map(previous.map(item => [item.clientId, item.latestAt ? new Date(item.latestAt).getTime() : 0]));
    const selected = [...matches].sort((left, right) => (observed.get(left.client.id) ?? 0) - (observed.get(right.client.id) ?? 0) || left.client.id.localeCompare(right.client.id)).slice(0, MAX_MATCHED_CALENDARS_PER_SYNC);
    const range = calendarRange(startedAt);
    let aggregatedClients = 0;
    for (const match of selected) {
      const parsed = calendarSchema.parse(await trainerizePost("/calendar/getList", {
        userID: Number(match.trainerizeId),
        startDate: range.start,
        endDate: range.end,
        unitDistance: "miles",
        unitWeight: "lbs",
      }));
      const aggregate = aggregateCalendar(parsed, range.end);
      await upsertClientSourceId(db, match.client.id, match.trainerizeId);
      await upsertAggregate(db, { clientId: match.client.id, periodStart: range.start, periodEnd: range.end, observedAt: startedAt, ...aggregate });
      aggregatedClients += 1;
    }
    const partial = matches.length > selected.length;
    const detail = `Read-only roster received; matched ${matches.length} active GHL clients by exact email and stored aggregate tracked workout/cardio activity for ${aggregatedClients}. Activity is informational and never changes retention risk.`;
    await db.update(retentionSyncRuns).set({ status: partial ? "partial" : "succeeded", finishedAt: new Date(), recordsRead: roster.users.length, safeDetail: detail }).where(eq(retentionSyncRuns.id, runId));
    await setSourceHealth(db, "trainerize", "healthy", detail, { lastSuccessAt: new Date(), lastError: null });
    return {
      status: partial ? "partial" : "healthy", rosterUsers: roster.users.length, matchedClients: matches.length, aggregatedClients,
      activityScope: "Read-only aggregate: tracked workout/cardio items and past scheduled workout/cardio items only; no raw calendar details and no risk impact.",
    };
  } catch (error) {
    const safe = safeErrorDetail(error, "Trainerize read-only roster/calendar sync failed.");
    await db.update(retentionSyncRuns).set({ status: "failed", finishedAt: new Date(), safeDetail: safe }).where(eq(retentionSyncRuns.id, runId));
    await setSourceHealth(db, "trainerize", "error", "Trainerize read-only activity sync failed; this does not affect client risk.", { lastError: safe });
    return { status: "error", rosterUsers: 0, matchedClients: 0, aggregatedClients: 0, activityScope: "No client-risk assessment was changed." };
  }
}
