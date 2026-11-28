export const DEFAULT_ACCOUNT_TIME_ZONE = "America/Chicago";

const DAY_MS = 24 * 60 * 60 * 1000;

type LocalDateTime = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

export type CycleWindow = {
  cycleDate: string;
  openedAt: string;
  dueAt: string;
  phase: "open" | "past_due";
};

function partValue(parts: Intl.DateTimeFormatPart[], kind: Intl.DateTimeFormatPartTypes): number {
  return Number(parts.find((part) => part.type === kind)?.value);
}

export function localDateTime(instant: Date, timeZone: string): LocalDateTime {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-iso8601", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  return {
    year: partValue(parts, "year"),
    month: partValue(parts, "month"),
    day: partValue(parts, "day"),
    hour: partValue(parts, "hour"),
    minute: partValue(parts, "minute"),
    second: partValue(parts, "second"),
  };
}

export function zonedInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let candidate = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const observed = localDateTime(new Date(candidate), timeZone);
    if (
      observed.year === year &&
      observed.month === month &&
      observed.day === day &&
      observed.hour === hour &&
      observed.minute === minute &&
      observed.second === 0
    ) {
      return new Date(candidate);
    }
    const observedAsUtc = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
    );
    candidate = target - (observedAsUtc - candidate);
  }
  throw new Error("The account-local check-in time could not be represented.");
}

function serialDate(year: number, month: number, day: number): number {
  return Math.trunc(Date.UTC(year, month - 1, day) / DAY_MS);
}

function isoDate(serial: number): string {
  const date = new Date(serial * DAY_MS);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

function wednesdayWindow(lastWednesday: number, timeZone: string) {
  const openDate = new Date(lastWednesday * DAY_MS);
  const dueDate = new Date((lastWednesday + 1) * DAY_MS);
  const openedAt = zonedInstant(
    openDate.getUTCFullYear(),
    openDate.getUTCMonth() + 1,
    openDate.getUTCDate(),
    5,
    0,
    timeZone,
  );
  const dueAt = zonedInstant(
    dueDate.getUTCFullYear(),
    dueDate.getUTCMonth() + 1,
    dueDate.getUTCDate(),
    0,
    0,
    timeZone,
  );
  return { cycleDate: isoDate(lastWednesday), openedAt, dueAt };
}

function lastWednesdaySerial(instant: Date, timeZone: string): number {
  const local = localDateTime(instant, timeZone);
  const today = serialDate(local.year, local.month, local.day);
  const weekday = new Date(today * DAY_MS).getUTCDay();
  return today - ((weekday - 3 + 7) % 7);
}

/** Same rule as the live missed-check-in zap: null until Thursday 00:00 in the account zone. */
export function zapMissedCycle(occurredAt: string, timeZone = DEFAULT_ACCOUNT_TIME_ZONE) {
  const occurred = new Date(occurredAt);
  if (!Number.isFinite(occurred.getTime())) return null;
  const window = wednesdayWindow(lastWednesdaySerial(occurred, timeZone), timeZone);
  if (occurred.getTime() < window.dueAt.getTime()) return null;
  return {
    cycleDate: window.cycleDate,
    openedAt: window.openedAt.toISOString(),
    dueAt: window.dueAt.toISOString(),
  };
}

export function missedCheckInEvent(contactId: string, occurredAt: string, timeZone = DEFAULT_ACCOUNT_TIME_ZONE) {
  const cycle = zapMissedCycle(occurredAt, timeZone);
  if (!cycle) return null;
  return {
    eventId: `ghl-missed:${contactId}:${cycle.cycleDate}`,
    cycleId: `${contactId}:${cycle.cycleDate}`,
    contactId,
    ...cycle,
    occurredAt,
  };
}

/** The Wednesday cycle that has already opened. Used by the 15-minute monitor. */
export function latestOpenedCycle(at: Date, timeZone = DEFAULT_ACCOUNT_TIME_ZONE): CycleWindow {
  let serial = lastWednesdaySerial(at, timeZone);
  let window = wednesdayWindow(serial, timeZone);
  if (at.getTime() < window.openedAt.getTime()) {
    serial -= 7;
    window = wednesdayWindow(serial, timeZone);
  }
  return {
    cycleDate: window.cycleDate,
    openedAt: window.openedAt.toISOString(),
    dueAt: window.dueAt.toISOString(),
    phase: at.getTime() >= window.dueAt.getTime() ? "past_due" : "open",
  };
}
