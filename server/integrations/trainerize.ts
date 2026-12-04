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
import { matchRosterByEmail, selectCurrentTrainingPlan, summarizeCalendar } from "./trainerizeCalendar";

const TRAINERIZE_BASE = "https://api.trainerize.com/v03";
const MAX_MATCHED_CALENDARS_PER_SYNC = 5;
const PERIOD_DAYS = 14;

const rosterSchema = z.object({
  users: z.array(z.unknown()).max(2000),
  total: z.number().int().nonnegative().optional(),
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
    clientId: string;
    periodStart: string;
    periodEnd: string;
    trackedWorkouts: number;
    pastScheduledWorkouts: number;
    trackedCardio: number;
    pastScheduledCardio: number;
    habitsTracked: number;
    habitsPastScheduled: number;
    habitsSeen: boolean;
    nutritionLoggedDays: number;
    nutritionSeen: boolean;
    programName: string | null;
    programStart: string | null;
    programEnd: string | null;
    observedAt: Date;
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
    habitsTracked: values.habitsTracked,
    habitsPastScheduled: values.habitsPastScheduled,
    habitsSeen: values.habitsSeen,
    nutritionLoggedDays: values.nutritionLoggedDays,
    nutritionSeen: values.nutritionSeen,
    programName: values.programName,
    programStart: values.programStart,
    programEnd: values.programEnd,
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
  habitItems: number;
  nutritionItems: number;
  plansRead: number;
  activityScope: string;
}> {
  const db = requireDb(await getDb());
  if (!ENV.trainerizeApiToken || !ENV.trainerizeGroupId) {
    await setSourceHealth(db, "trainerize", "awaiting_setup", "Trainerize credentials are awaiting protected runtime configuration.");
    return { status: "awaiting_setup", rosterUsers: 0, matchedClients: 0, aggregatedClients: 0, habitItems: 0, nutritionItems: 0, plansRead: 0, activityScope: "No roster/calendar read was attempted." };
  }

  const startedAt = new Date();
  const runId = randomUUID();
  await db.insert(retentionSyncRuns).values({ id: runId, source: "trainerize", runKind: "roster_calendar_activity", status: "started", startedAt, recordsRead: 0 });
  try {
    // Trainerize has returned the full roster even with count=1; response size is validated and never relied on as a limit.
    const roster = rosterSchema.parse(await trainerizePost("/user/getClientList", { view: "allActive", sort: "name", start: 0, count: 1 }));
    const liveClients = await db
      .select({ id: retentionClients.id, email: retentionClients.email })
      .from(retentionClients)
      .where(and(eq(retentionClients.eligibility, "active"), isNotNull(retentionClients.email)));
    const matched = matchRosterByEmail(roster, liveClients);
    const matches = matched.matches;
    // Rotate bounded reads: repeated runs must not permanently cover only the first twenty.
    const previous = matches.length ? await db.select({ clientId: retentionActivityAggregates.clientId, latestAt: sql<string | null>`max(${retentionActivityAggregates.observedAt})` }).from(retentionActivityAggregates).where(inArray(retentionActivityAggregates.clientId, matches.map(match => match.client.id))).groupBy(retentionActivityAggregates.clientId) : [];
    const observed = new Map(previous.map(item => [item.clientId, item.latestAt ? new Date(item.latestAt).getTime() : 0]));
    const selected = [...matches].sort((left, right) => (observed.get(left.client.id) ?? 0) - (observed.get(right.client.id) ?? 0) || left.client.id.localeCompare(right.client.id)).slice(0, MAX_MATCHED_CALENDARS_PER_SYNC);
    const range = calendarRange(startedAt);
    let aggregatedClients = 0;
    let habitItems = 0;
    let nutritionDays = 0;
    let plansRead = 0;
    let ambiguousPlans = 0;
    for (const match of selected) {
      const userId = Number(match.trainerizeId);
      const calendar = summarizeCalendar(await trainerizePost("/calendar/getList", {
        userID: userId,
        startDate: range.start,
        endDate: range.end,
        unitDistance: "miles",
        unitWeight: "lbs",
      }), range.end);
      if (!calendar) continue;
      await pause();
      const plan = selectCurrentTrainingPlan(await trainerizePost("/trainingPlan/getList", { userid: userId }), range.end);
      if (plan.ambiguous) ambiguousPlans += 1;
      if (plan.programStart) plansRead += 1;
      habitItems += calendar.habitsTracked + calendar.habitsPastScheduled;
      nutritionDays += calendar.nutritionLoggedDays;
      await upsertClientSourceId(db, match.client.id, match.trainerizeId);
      await upsertAggregate(db, {
        clientId: match.client.id,
        periodStart: range.start,
        periodEnd: range.end,
        observedAt: startedAt,
        trackedWorkouts: calendar.trackedWorkouts,
        pastScheduledWorkouts: calendar.pastScheduledWorkouts,
        trackedCardio: calendar.trackedCardio,
        pastScheduledCardio: calendar.pastScheduledCardio,
        habitsTracked: calendar.habitsTracked,
        habitsPastScheduled: calendar.habitsPastScheduled,
        habitsSeen: calendar.habitsSeen,
        nutritionLoggedDays: calendar.nutritionLoggedDays,
        nutritionSeen: calendar.nutritionSeen,
        programName: plan.programName,
        programStart: plan.programStart,
        programEnd: plan.programEnd,
      });
      aggregatedClients += 1;
      await pause();
    }
    const partial = matches.length > selected.length;
    const habitNote = habitItems > 0
      ? `${habitItems} habit calendar items were counted.`
      : "No habit items were on /calendar/getList for this run, so habit scoring was left unchanged.";
    const detail = `Read-only roster: ${matched.rosterUsers} users, ${matched.withEmail} with email, ${matched.withoutEmail} without email, ${matched.ambiguousEmails} duplicate emails skipped. Exact email matches ${matches.length}. This run read ${aggregatedClients} calendars and ${plansRead} current training plans (${ambiguousPlans} ambiguous plans stored as unknown). Nutrition logged days ${nutritionDays} are coverage only and are not a score. ${habitNote} Unknown program phase is not a missed check-in.`;
    await db.update(retentionSyncRuns).set({ status: partial ? "partial" : "succeeded", finishedAt: new Date(), recordsRead: roster.users.length, safeDetail: detail }).where(eq(retentionSyncRuns.id, runId));
    await setSourceHealth(db, "trainerize", "healthy", detail, { lastSuccessAt: new Date(), lastError: null });
    return {
      status: partial ? "partial" : "healthy",
      rosterUsers: matched.rosterUsers,
      matchedClients: matches.length,
      aggregatedClients,
      habitItems,
      nutritionItems: nutritionDays,
      plansRead,
      activityScope: "Counts and program dates only. Habit scoring stays off unless the calendar itself contains habit items. Nutrition is not a score. No message, photo, comment, note, or meal detail is stored.",
    };
  } catch (error) {
    const safe = safeErrorDetail(error, "Trainerize read-only roster/calendar sync failed.");
    await db.update(retentionSyncRuns).set({ status: "failed", finishedAt: new Date(), safeDetail: safe }).where(eq(retentionSyncRuns.id, runId));
    await setSourceHealth(db, "trainerize", "error", "Trainerize read-only activity sync failed; this does not affect client risk.", { lastError: safe });
    return { status: "error", rosterUsers: 0, matchedClients: 0, aggregatedClients: 0, habitItems: 0, nutritionItems: 0, plansRead: 0, activityScope: "No client-risk assessment was changed." };
  }
}

function pause(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 200));
}
