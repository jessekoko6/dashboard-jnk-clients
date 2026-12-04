/**
 * Turns documented Trainerize read payloads into counts and dates.
 * Titles, instructions, meal names, photos, comments, and notes are dropped.
 */

export type CalendarCounts = {
  trackedWorkouts: number;
  pastScheduledWorkouts: number;
  trackedCardio: number;
  pastScheduledCardio: number;
  habitsTracked: number;
  habitsPastScheduled: number;
  habitsSeen: boolean;
  nutritionLoggedDays: number;
  nutritionSeen: boolean;
  itemTypes: string[];
};

export type TrainingPlanSummary = {
  programName: string | null;
  programStart: string | null;
  programEnd: string | null;
  /** True when more than one plan covers today. Nothing is chosen. */
  ambiguous: boolean;
};

export type RosterMatch<T> = {
  matches: { client: T; trainerizeId: string }[];
  rosterUsers: number;
  withEmail: number;
  withoutEmail: number;
  ambiguousEmails: number;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const TYPE_TOKEN = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function itemKind(type: string): "workout" | "cardio" | "habit" | "nutrition" | "other" {
  const lower = type.toLowerCase();
  if (lower.startsWith("workout")) return "workout";
  if (lower === "cardio" || lower.startsWith("cardio")) return "cardio";
  if (lower.includes("habit")) return "habit";
  if (lower.includes("nutrition") || lower === "meal" || lower.startsWith("meal")) return "nutrition";
  return "other";
}

/**
 * Official /calendar/getList items use type and status.
 * Documented types are workout, cardio, bodystat, photo, reminder, fms, and dailyMessage.
 * Habit and nutrition are counted only when an item type actually says so.
 */
export function summarizeCalendar(calendar: unknown, today: string): CalendarCounts | null {
  const root = record(calendar);
  const days = root?.calendar;
  if (!Array.isArray(days)) return null;
  const counts: CalendarCounts = {
    trackedWorkouts: 0,
    pastScheduledWorkouts: 0,
    trackedCardio: 0,
    pastScheduledCardio: 0,
    habitsTracked: 0,
    habitsPastScheduled: 0,
    habitsSeen: false,
    nutritionLoggedDays: 0,
    nutritionSeen: false,
    itemTypes: [],
  };
  const types = new Set<string>();
  const nutritionLogged = new Set<string>();
  for (const day of days) {
    const dayRecord = record(day);
    if (!dayRecord) continue;
    const date = typeof dayRecord.date === "string" && DATE_ONLY.test(dayRecord.date) ? dayRecord.date : "";
    const items = Array.isArray(dayRecord.items) ? dayRecord.items : [];
    for (const item of items) {
      const itemRecord = record(item);
      const type = typeof itemRecord?.type === "string" ? itemRecord.type : "";
      const status = typeof itemRecord?.status === "string" ? itemRecord.status : "";
      if (!TYPE_TOKEN.test(type)) continue;
      types.add(type);
      const kind = itemKind(type);
      const past = Boolean(date) && date < today;
      if (kind === "habit") counts.habitsSeen = true;
      if (kind === "nutrition") counts.nutritionSeen = true;
      if (status === "tracked") {
        if (kind === "workout") counts.trackedWorkouts += 1;
        if (kind === "cardio") counts.trackedCardio += 1;
        if (kind === "habit") counts.habitsTracked += 1;
        if (kind === "nutrition" && date) nutritionLogged.add(date);
      } else if (status === "scheduled" && past) {
        if (kind === "workout") counts.pastScheduledWorkouts += 1;
        if (kind === "cardio") counts.pastScheduledCardio += 1;
        if (kind === "habit") counts.habitsPastScheduled += 1;
      }
    }
  }
  counts.nutritionLoggedDays = nutritionLogged.size;
  counts.itemTypes = [...types].sort();
  return counts;
}

export function selectCurrentTrainingPlan(plans: unknown, today: string): TrainingPlanSummary {
  const root = record(plans);
  const list = root?.plans;
  if (!Array.isArray(list)) return { programName: null, programStart: null, programEnd: null, ambiguous: false };
  const current = list.flatMap(plan => {
    const row = record(plan);
    if (!row) return [];
    const start = typeof row.startDate === "string" && DATE_ONLY.test(row.startDate) ? row.startDate : null;
    const end = typeof row.endDate === "string" && DATE_ONLY.test(row.endDate) ? row.endDate : null;
    if (!start || start > today) return [];
    if (end && end < today) return [];
    const name = typeof row.name === "string" ? row.name.replace(/[\r\n]+/g, " ").trim().slice(0, 160) : "";
    return [{ name: name || null, start, end }];
  });
  if (current.length !== 1) {
    return { programName: null, programStart: null, programEnd: null, ambiguous: current.length > 1 };
  }
  return {
    programName: current[0]!.name,
    programStart: current[0]!.start,
    programEnd: current[0]!.end,
    ambiguous: false,
  };
}

/** Exact email only. Duplicate emails on either side are skipped, not guessed. */
export function matchRosterByEmail<T extends { id: string; email: string | null }>(
  users: unknown,
  clients: readonly T[]
): RosterMatch<T> {
  const root = record(users);
  const list = Array.isArray(root?.users) ? root.users : Array.isArray(users) ? users : [];
  const emailCounts = new Map<string, number>();
  for (const client of clients) {
    const email = normalizeEmail(client.email);
    if (!email) continue;
    emailCounts.set(email, (emailCounts.get(email) ?? 0) + 1);
  }
  const seenTrainerize = new Map<string, number>();
  let withEmail = 0;
  let withoutEmail = 0;
  const candidates: { email: string; trainerizeId: string }[] = [];
  for (const user of list) {
    const row = record(user);
    if (!row) continue;
    const id = row.id === undefined || row.id === null ? "" : String(row.id);
    if (!/^[0-9]{1,18}$/.test(id)) continue;
    const email = normalizeEmail(typeof row.email === "string" ? row.email : null);
    if (!email) {
      withoutEmail += 1;
      continue;
    }
    withEmail += 1;
    seenTrainerize.set(email, (seenTrainerize.get(email) ?? 0) + 1);
    candidates.push({ email, trainerizeId: id });
  }
  let ambiguousEmails = 0;
  const ambiguous = new Set<string>();
  for (const [email, count] of seenTrainerize) {
    if (count > 1 || (emailCounts.get(email) ?? 0) > 1) ambiguous.add(email);
  }
  const matches: RosterMatch<T>["matches"] = [];
  const usedClients = new Set<string>();
  for (const candidate of candidates) {
    if (ambiguous.has(candidate.email)) {
      ambiguousEmails += 1;
      continue;
    }
    const client = clients.find(item => normalizeEmail(item.email) === candidate.email);
    if (!client || usedClients.has(client.id)) continue;
    usedClients.add(client.id);
    matches.push({ client, trainerizeId: candidate.trainerizeId });
  }
  return {
    matches,
    rosterUsers: list.length,
    withEmail,
    withoutEmail,
    ambiguousEmails,
  };
}

export type HabitTotals = {
  /** A readable list, including an empty one. Unparseable lists stay scorable as insufficient. */
  seen: boolean;
  completed: number;
  programmed: number;
  windowStart: string | null;
  windowEnd: string | null;
};

const HABIT_PAGE = 50;

/** One page of POST /habits/getList. Names and portion objects are ignored. */
export function readHabitsPage(body: unknown): { total: number | null; count: number; rows: { totalItems: number; totalCompleted: number; startDate: string | null; endDate: string | null }[] } | null {
  const root = record(body);
  if (!root || !Array.isArray(root.habits)) return null;
  const total = Number.isInteger(root.total) && (root.total as number) >= 0 ? root.total as number : null;
  const rows = [];
  for (const habit of root.habits) {
    const row = record(habit);
    const programmed = row?.totalItems;
    const completed = row?.totalCompleted;
    if (!Number.isInteger(programmed) || !Number.isInteger(completed)) return null;
    if ((programmed as number) < 0 || (completed as number) < 0 || (completed as number) > (programmed as number)) return null;
    const start = typeof row?.startDate === "string" && DATE_ONLY.test(row.startDate) ? row.startDate : null;
    const end = typeof row?.endDate === "string" && DATE_ONLY.test(row.endDate) ? row.endDate : null;
    rows.push({ totalItems: programmed as number, totalCompleted: completed as number, startDate: start, endDate: end });
  }
  return { total, count: root.habits.length, rows };
}

export function combineHabitPages(pages: { total: number | null; rows: { totalItems: number; totalCompleted: number; startDate: string | null; endDate: string | null }[] }[], truncated: boolean): HabitTotals {
  if (truncated) return { seen: true, completed: 0, programmed: 0, windowStart: null, windowEnd: null };
  let completed = 0;
  let programmed = 0;
  let windowStart: string | null = null;
  let windowEnd: string | null = null;
  for (const page of pages) {
    for (const row of page.rows) {
      completed += row.totalCompleted;
      programmed += row.totalItems;
      if (row.startDate && (!windowStart || row.startDate < windowStart)) windowStart = row.startDate;
      if (row.endDate && (!windowEnd || row.endDate > windowEnd)) windowEnd = row.endDate;
    }
  }
  return { seen: true, completed, programmed, windowStart, windowEnd };
}

export const HABIT_PAGE_SIZE = HABIT_PAGE;
export const HABIT_MAX_PAGES = 4;

export function activityRatio(input: {
  fresh: boolean;
  seen: boolean;
  completed: number;
  programmed: number;
}): { connected: false } | { connected: true; completed: number; programmed: number } {
  if (!input.fresh || !input.seen) return { connected: false };
  return { connected: true, completed: input.completed, programmed: input.programmed };
}

export function normalizeEmail(value: string | null | undefined): string | null {
  if (!value) return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254 || /\s/.test(email)) return null;
  const parts = email.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]?.includes(".")) return null;
  return email;
}
