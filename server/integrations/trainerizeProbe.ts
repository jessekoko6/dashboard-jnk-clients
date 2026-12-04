import { and, eq, sql } from "drizzle-orm";
import { retentionClientSourceIds, retentionClients } from "../../drizzle/schema";
import { getDb } from "../db";
import { isEligibleForActiveRetentionWork } from "../retention/service";

/**
 * Read-only Trainerize check for one active client.
 * The only confirmed reads in this app are POST /user/getClientList and
 * POST /calendar/getList. Trainerize uses POST for those reads; this module
 * never calls a write, and it never calls message, photo, comment, or note APIs.
 * Nothing is stored. Values are discarded; the report keeps names, counts, and dates.
 */

const TRAINERIZE_BASE = "https://api.trainerize.com/v03";
const ROSTER_PATH = "/user/getClientList";
const CALENDAR_PATH = "/calendar/getList";
const PLAN_PATH = "/trainingPlan/getList";
const HABITS_PATH = "/habits/getList";
const WINDOW_DAYS = 14;

export type ProbeSlice = {
  result: "ok" | "failed" | "not available";
  httpStatus: number | null;
  fieldNames: string[];
  recordCount: number | null;
  dayCount: number | null;
  dateRange: { start: string; end: string } | null;
};

export type TrainerizeDataProbe = {
  workouts: ProbeSlice;
  nutrition: ProbeSlice;
  habits: ProbeSlice;
  programPhase: ProbeSlice;
};

type FetchImpl = typeof fetch;
type ActiveMatch = { email: string | null; trainerizeId: string | null };

function isBlockedKey(key: string): boolean {
  return /^(notes?|comments?|messages?|body|text|excerpt|caption|feedback|email|phone|name|firstname|lastname|fullname|photo|photos|image|images|mealphoto)$/i.test(key)
    || /note|comment|message|photo|image/i.test(key);
}

function notAvailable(httpStatus: number | null = null): ProbeSlice {
  return { result: "not available", httpStatus, fieldNames: [], recordCount: null, dayCount: null, dateRange: null };
}

function failed(httpStatus: number | null): ProbeSlice {
  return { result: "failed", httpStatus, fieldNames: [], recordCount: null, dayCount: null, dateRange: null };
}

function unavailableProbe(): TrainerizeDataProbe {
  return { workouts: notAvailable(), nutrition: notAvailable(), habits: notAvailable(), programPhase: notAvailable() };
}

export function summarizeTrainerizeProbe(input: {
  rosterStatus: number | null;
  user: Record<string, unknown> | null;
  calendarStatus: number | null;
  calendar: unknown;
  planStatus?: number | null;
  plans?: unknown;
  habitsStatus?: number | null;
  habits?: unknown;
  dateRange: { start: string; end: string };
}): TrainerizeDataProbe {
  const programPhase = input.planStatus === undefined
    ? phaseSlice(input.user, input.rosterStatus)
    : planSlice(input.plans, input.planStatus);
  const workouts = calendarSlice(input.calendar, input.calendarStatus, input.dateRange, "workout");
  const nutrition = calendarSlice(input.calendar, input.calendarStatus, input.dateRange, "nutrition");
  const habits = input.habitsStatus === undefined
    ? calendarSlice(input.calendar, input.calendarStatus, input.dateRange, "habit")
    : habitListSlice(input.habits, input.habitsStatus);
  return { workouts, nutrition, habits, programPhase };
}

function phaseSlice(user: Record<string, unknown> | null, httpStatus: number | null): ProbeSlice {
  if (httpStatus === null) return notAvailable();
  if (httpStatus !== 200 || !user) return failed(httpStatus);
  const fieldNames = phaseFieldNames(user);
  if (!fieldNames.length) return notAvailable(httpStatus);
  return {
    result: "ok",
    httpStatus,
    fieldNames,
    recordCount: 1,
    dayCount: null,
    dateRange: null,
  };
}

function phaseFieldNames(user: Record<string, unknown>): string[] {
  const names = new Set<string>();
  for (const [key, value] of Object.entries(user)) {
    if (isBlockedKey(key) || !/phase|program/i.test(key)) continue;
    names.add(key);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const nested of Object.keys(value as Record<string, unknown>)) {
        if (!isBlockedKey(nested)) names.add(nested);
      }
    }
  }
  return [...names].sort().slice(0, 40);
}

const PLAN_FIELDS = new Set(["id", "name", "startDate", "endDate", "duration", "durationType"]);
const HABIT_FIELDS = new Set(["totalItems", "totalCompleted", "startDate", "endDate"]);

function habitListSlice(body: unknown, httpStatus: number | null): ProbeSlice {
  if (httpStatus === null) return notAvailable();
  if (httpStatus !== 200) return failed(httpStatus);
  if (!body || typeof body !== "object" || Array.isArray(body)) return failed(httpStatus);
  const habits = (body as { habits?: unknown }).habits;
  if (!Array.isArray(habits)) return notAvailable(httpStatus);
  const fieldNames = new Set<string>();
  for (const habit of habits) {
    if (!habit || typeof habit !== "object" || Array.isArray(habit)) continue;
    for (const key of Object.keys(habit)) {
      if (HABIT_FIELDS.has(key)) fieldNames.add(key);
    }
  }
  if (!habits.length) {
    return { result: "ok", httpStatus, fieldNames: [], recordCount: 0, dayCount: null, dateRange: null };
  }
  return {
    result: "ok",
    httpStatus,
    fieldNames: [...fieldNames].sort(),
    recordCount: habits.length,
    dayCount: null,
    dateRange: null,
  };
}

function planSlice(plans: unknown, httpStatus: number | null): ProbeSlice {
  if (httpStatus === null) return notAvailable();
  if (httpStatus !== 200) return failed(httpStatus);
  if (!plans || typeof plans !== "object" || Array.isArray(plans)) return failed(httpStatus);
  const list = (plans as { plans?: unknown }).plans;
  if (!Array.isArray(list)) return notAvailable(httpStatus);
  const fieldNames = new Set<string>();
  for (const plan of list) {
    if (!plan || typeof plan !== "object" || Array.isArray(plan)) continue;
    for (const key of Object.keys(plan)) {
      if (PLAN_FIELDS.has(key)) fieldNames.add(key);
    }
  }
  if (!fieldNames.size) return notAvailable(httpStatus);
  return {
    result: "ok",
    httpStatus,
    fieldNames: [...fieldNames].sort(),
    recordCount: list.length,
    dayCount: null,
    dateRange: null,
  };
}

function calendarSlice(
  calendar: unknown,
  httpStatus: number | null,
  dateRange: { start: string; end: string },
  kind: "nutrition" | "habit" | "workout"
): ProbeSlice {
  if (httpStatus === null) return notAvailable();
  if (httpStatus !== 200) return failed(httpStatus);
  const days = calendarDays(calendar);
  if (!days) return failed(httpStatus);
  const matched = days.flatMap(day =>
    day.items.filter(item => itemKind(item) === kind).map(item => ({ date: day.date, item }))
  );
  if (!matched.length) return notAvailable(httpStatus);
  const fieldNames = new Set<string>();
  for (const row of matched) {
    for (const key of Object.keys(row.item)) {
      if (!isBlockedKey(key)) fieldNames.add(key);
    }
  }
  const dates = new Set(matched.map(row => row.date).filter(Boolean));
  return {
    result: "ok",
    httpStatus,
    fieldNames: [...fieldNames].sort().slice(0, 40),
    recordCount: matched.length,
    dayCount: dates.size,
    dateRange,
  };
}

function calendarDays(calendar: unknown): { date: string; items: Record<string, unknown>[] }[] | null {
  if (!calendar || typeof calendar !== "object" || Array.isArray(calendar)) return null;
  const days = (calendar as { calendar?: unknown }).calendar;
  if (!Array.isArray(days)) return null;
  return days.slice(0, 40).map(day => {
    if (!day || typeof day !== "object") return { date: "", items: [] };
    const record = day as { date?: unknown; items?: unknown };
    const date = typeof record.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(record.date) ? record.date : "";
    const items = Array.isArray(record.items) ? record.items.filter(isRecord).slice(0, 200) : [];
    return { date, items };
  });
}

function itemKind(item: Record<string, unknown>): "nutrition" | "habit" | "workout" | null {
  const type = typeof item.type === "string" ? item.type : "";
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(type)) return null;
  const lower = type.toLowerCase();
  if (lower.startsWith("workout")) return "workout";
  if (lower.includes("habit")) return "habit";
  if (lower.includes("nutrition") || lower === "meal" || lower.startsWith("meal")) return "nutrition";
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export async function probeTrainerizeData(
  query: string,
  options?: {
    fetchImpl?: FetchImpl;
    now?: Date;
    env?: NodeJS.ProcessEnv;
    findClient?: (query: string) => Promise<ActiveMatch | "ambiguous" | null>;
    emailIsActive?: (email: string) => Promise<boolean>;
  }
): Promise<TrainerizeDataProbe> {
  const env = options?.env ?? process.env;
  const findClient = options?.findClient ?? findActiveClient;
  const match = await findClient(query);
  if (!match || match === "ambiguous") return unavailableProbe();
  if (!env.TRAINERIZE_API_TOKEN || !env.TRAINERIZE_GROUP_ID) return unavailableProbe();

  const fetchImpl = options?.fetchImpl ?? fetch;
  const dateRange = windowRange(options?.now ?? new Date());
  const roster = await trainerizeRead(fetchImpl, env, ROSTER_PATH, {
    view: "allActive",
    sort: "name",
    start: 0,
    count: 1,
  });
  const user = matchUser(roster.body, query, match);
  if (roster.status !== 200 || !user) {
    return {
      workouts: notAvailable(),
      nutrition: notAvailable(),
      habits: notAvailable(),
      programPhase: roster.status === 200 ? notAvailable(roster.status) : failed(roster.status),
    };
  }
  const userEmail = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  const userId = Number(user.id);
  const emailOk = options?.emailIsActive
    ? userEmail ? await options.emailIsActive(userEmail) : false
    : await activeEmail(userEmail);
  const idOk = match.trainerizeId ? String(user.id ?? "") === match.trainerizeId : false;
  const emailMatches = Boolean(match.email && userEmail && userEmail === match.email);
  if (!emailOk || (!emailMatches && !idOk) || !Number.isInteger(userId) || userId <= 0) {
    return { workouts: notAvailable(), nutrition: notAvailable(), habits: notAvailable(), programPhase: notAvailable(roster.status) };
  }

  const calendar = await trainerizeRead(fetchImpl, env, CALENDAR_PATH, {
    userID: userId,
    startDate: dateRange.start,
    endDate: dateRange.end,
    unitDistance: "miles",
    unitWeight: "lbs",
  });
  const plans = await trainerizeRead(fetchImpl, env, PLAN_PATH, { userid: userId });
  const habits = await trainerizeRead(fetchImpl, env, HABITS_PATH, {
    userID: userId,
    status: "current",
    start: 0,
    count: 50,
  });
  return summarizeTrainerizeProbe({
    rosterStatus: roster.status,
    user,
    calendarStatus: calendar.status,
    calendar: calendar.body,
    planStatus: plans.status,
    plans: plans.body,
    habitsStatus: habits.status,
    habits: habits.body,
    dateRange,
  });
}

function matchUser(body: unknown, query: string, match: ActiveMatch): Record<string, unknown> | null {
  if (!isRecord(body) || !Array.isArray(body.users)) return null;
  const needleEmail = query.includes("@") ? query.trim().toLowerCase() : match.email;
  const needleId = /^[0-9]{1,18}$/.test(query.trim()) ? query.trim() : match.trainerizeId;
  for (const user of body.users) {
    if (!isRecord(user)) continue;
    const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
    const id = user.id === undefined || user.id === null ? "" : String(user.id);
    if (needleEmail && email === needleEmail) return user;
    if (needleId && id === needleId) return user;
  }
  return null;
}

async function trainerizeRead(
  fetchImpl: FetchImpl,
  env: NodeJS.ProcessEnv,
  path: string,
  payload: Record<string, unknown>
): Promise<{ status: number | null; body: unknown }> {
  if (path !== ROSTER_PATH && path !== CALENDAR_PATH && path !== PLAN_PATH && path !== HABITS_PATH) return { status: null, body: null };
  const token = env.TRAINERIZE_API_TOKEN ?? "";
  const groupId = env.TRAINERIZE_GROUP_ID ?? "";
  if (!token || !groupId) return { status: null, body: null };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetchImpl(`${TRAINERIZE_BASE}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: {
        authorization: `Basic ${Buffer.from(`${groupId}:${token}`, "utf8").toString("base64")}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (response.status !== 200) return { status: response.status, body: null };
    const text = await response.text();
    if (text.length > 1_000_000) return { status: response.status, body: null };
    return { status: response.status, body: JSON.parse(text) as unknown };
  } catch {
    return { status: null, body: null };
  } finally {
    clearTimeout(timer);
  }
}

function windowRange(now: Date): { start: string; end: string } {
  const end = now.toISOString().slice(0, 10);
  const startDate = new Date(now);
  startDate.setUTCDate(startDate.getUTCDate() - WINDOW_DAYS);
  return { start: startDate.toISOString().slice(0, 10), end };
}

async function findActiveClient(query: string): Promise<ActiveMatch | "ambiguous" | null> {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable");
  const needle = query.trim();
  const email = needle.includes("@") ? needle.toLowerCase() : null;
  const trainerizeId = /^[0-9]{1,18}$/.test(needle) ? needle : null;
  if (!email && !trainerizeId) return null;
  if (email) {
    const rows = await db
      .select()
      .from(retentionClients)
      .where(sql`lower(${retentionClients.email}) = ${email}`);
    const active = rows.filter(isEligibleForActiveRetentionWork);
    if (active.length !== 1 || !active[0].email) return active.length > 1 ? "ambiguous" : null;
    const link = await db
      .select({ externalId: retentionClientSourceIds.externalId })
      .from(retentionClientSourceIds)
      .where(and(
        eq(retentionClientSourceIds.source, "trainerize"),
        eq(retentionClientSourceIds.clientId, active[0].id)
      ))
      .limit(1);
    return { email: active[0].email.trim().toLowerCase(), trainerizeId: link[0]?.externalId ?? null };
  }
  const links = await db
    .select({ clientId: retentionClientSourceIds.clientId, externalId: retentionClientSourceIds.externalId })
    .from(retentionClientSourceIds)
    .where(and(
      eq(retentionClientSourceIds.source, "trainerize"),
      eq(retentionClientSourceIds.externalId, trainerizeId!)
    ))
    .limit(2);
  if (links.length !== 1) return { email: null, trainerizeId };
  const client = await db.select().from(retentionClients).where(eq(retentionClients.id, links[0].clientId)).limit(1);
  if (!client[0] || !isEligibleForActiveRetentionWork(client[0]) || !client[0].email) return null;
  return { email: client[0].email.trim().toLowerCase(), trainerizeId: links[0].externalId };
}

async function activeEmail(email: string): Promise<boolean> {
  if (!email) return false;
  const db = await getDb();
  if (!db) return false;
  const rows = await db
    .select()
    .from(retentionClients)
    .where(sql`lower(${retentionClients.email}) = ${email}`);
  return rows.filter(isEligibleForActiveRetentionWork).length === 1;
}
