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
import {
  combineHabitPages,
  HABIT_MAX_PAGES,
  HABIT_PAGE_SIZE,
  matchRosterByEmail,
  readHabitsPage,
  selectCurrentTrainingPlan,
  summarizeCalendar,
  type HabitTotals,
} from "./trainerizeCalendar";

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
    habitWindowStart: string | null;
    habitWindowEnd: string | null;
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
    habitWindowStart: values.habitWindowStart,
    habitWindowEnd: values.habitWindowEnd,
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
    let habitReads = 0;
    let habitsWithItems = 0;
    let habitReadsUnparsed = 0;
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
      nutritionDays += calendar.nutritionLoggedDays;
      await pause();
      const habits = await readCurrentHabits(userId);
      habitReads += 1;
      if (habits.programmed > 0) habitsWithItems += 1;
      if (habits.programmed === 0) habitReadsUnparsed += habits.unparsed ? 1 : 0;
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
        habitsTracked: habits.completed,
        habitsPastScheduled: Math.max(0, habits.programmed - habits.completed),
        habitsSeen: habits.seen,
        nutritionLoggedDays: calendar.nutritionLoggedDays,
        nutritionSeen: calendar.nutritionSeen,
        programName: plan.programName,
        programStart: plan.programStart,
        programEnd: plan.programEnd,
        habitWindowStart: habits.windowStart,
        habitWindowEnd: habits.windowEnd,
      });
      aggregatedClients += 1;
      await pause();
    }
    const partial = matches.length > selected.length;
    const detail = `Read-only roster: ${matched.rosterUsers} users, ${matched.withEmail} with email, ${matched.withoutEmail} without email, ${matched.ambiguousEmails} duplicate emails skipped. Exact email matches ${matches.length}. This run read ${aggregatedClients} calendars, ${habitReads} current habit lists (${habitsWithItems} with totalItems above zero, ${habitReadsUnparsed} unparseable), and ${plansRead} current training plans (${ambiguousPlans} ambiguous plans stored as unknown). Habit totals are for the current assignment, not one day. Nutrition logged days ${nutritionDays} are coverage only and are not a score. Unknown program phase is not a missed check-in.`;
    await db.update(retentionSyncRuns).set({ status: partial ? "partial" : "succeeded", finishedAt: new Date(), recordsRead: roster.users.length, safeDetail: detail }).where(eq(retentionSyncRuns.id, runId));
    await setSourceHealth(db, "trainerize", "healthy", detail, { lastSuccessAt: new Date(), lastError: null });
    return {
      status: partial ? "partial" : "healthy",
      rosterUsers: matched.rosterUsers,
      matchedClients: matches.length,
      aggregatedClients,
      habitItems: habitsWithItems,
      nutritionItems: nutritionDays,
      plansRead,
      activityScope: "Workout counts, current-habit totalItems and totalCompleted, nutrition day coverage, and program dates. Habit names and portion fields are not stored. Nutrition is not a score.",
    };
  } catch (error) {
    const safe = safeErrorDetail(error, "Trainerize read-only roster/calendar sync failed.");
    await db.update(retentionSyncRuns).set({ status: "failed", finishedAt: new Date(), safeDetail: safe }).where(eq(retentionSyncRuns.id, runId));
    await setSourceHealth(db, "trainerize", "error", "Trainerize read-only activity sync failed; this does not affect client risk.", { lastError: safe });
    return { status: "error", rosterUsers: 0, matchedClients: 0, aggregatedClients: 0, habitItems: 0, nutritionItems: 0, plansRead: 0, activityScope: "No client-risk assessment was changed." };
  }
}

async function readCurrentHabits(userId: number): Promise<HabitTotals & { unparsed: boolean }> {
  const pages = [];
  let total: number | null = null;
  let fetched = 0;
  for (let page = 0; page < HABIT_MAX_PAGES; page += 1) {
    let body: unknown;
    try {
      body = await trainerizePost("/habits/getList", {
        userID: userId,
        status: "current",
        start: page * HABIT_PAGE_SIZE,
        count: HABIT_PAGE_SIZE,
      });
    } catch {
      return { seen: true, completed: 0, programmed: 0, windowStart: null, windowEnd: null, unparsed: true };
    }
    const parsed = readHabitsPage(body);
    if (!parsed) return { seen: true, completed: 0, programmed: 0, windowStart: null, windowEnd: null, unparsed: true };
    total = parsed.total;
    pages.push(parsed);
    fetched += parsed.count;
    const done = parsed.count < HABIT_PAGE_SIZE || (total !== null && fetched >= total);
    if (done) {
      const truncated = total !== null && fetched < total;
      return { ...combineHabitPages(pages, truncated), unparsed: truncated };
    }
    await pause();
  }
  return { seen: true, completed: 0, programmed: 0, windowStart: null, windowEnd: null, unparsed: true };
}

function pause(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 200));
}
