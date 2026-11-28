import type { Cadence } from "@shared/retention";

export type CheckinEligibility =
  | "active"
  | "paused"
  | "cancelled"
  | "completed"
  | "unknown";

export type CheckinPlannerIssue =
  | "invalid_contact_id"
  | "unverified_cadence"
  | "monthly_calendar_mapping_unverified"
  | "invalid_time_zone"
  | "invalid_monitoring_baseline"
  | "invalid_client_start_date"
  | "invalid_first_checkin_date"
  | "first_checkin_date_not_wednesday"
  | "unrepresentable_local_checkin_window";

export type ExpectedCheckinCycle = {
  /** Stable source identity: contact ID plus the account-local Wednesday date. */
  cycleId: string;
  contactId: string;
  cadence: "weekly" | "biweekly";
  timeZone: string;
  localWednesday: string;
  openedAt: string;
  dueAt: string;
  /** A survey allowlist, not a cadence inference mechanism. */
  expectedSurveyIds: readonly string[];
};

export type CheckinPlannerInput = {
  contactId: string;
  cadence: Cadence;
  eligibility: CheckinEligibility;
  /** Required IANA time zone; the host/default time zone is never used. */
  timeZone: string;
  /** Actual moment monitoring was enabled, not the earliest available history. */
  monitoringStartedAt: Date;
  /** Authoritative client start, if known. Date-only values are account-local dates. */
  startDate?: string | Date | null;
  /**
   * Relevant first weekly or first biweekly check-in source anchor. Date-only
   * values are account-local dates; an ISO value is converted into account-local
   * calendar time. Biweekly cadence requires this anchor.
   */
  firstCheckinDate?: string | Date | null;
  /** Testable clock; defaults to the actual current instant. */
  now?: Date;
};

export type CheckinPlannerResult = {
  cycles: ExpectedCheckinCycle[];
  issue?: CheckinPlannerIssue;
};

/** This planner deliberately returns a small recent calendar horizon, never a historical backfill. */
export const MAX_EXPECTED_CYCLES = 3;

const WEEKLY_SURVEY_IDS = [
  "6ZP86gKH2fzZ1K1ijBHM",
  "LCAGRctakc2OvaUUhXm1",
] as const;
const BIWEEKLY_SURVEY_IDS = ["sbZ92lskISzzgIpTNBAs"] as const;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEDNESDAY = 3;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ABSOLUTE_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

type LocalDate = {
  year: number;
  month: number;
  day: number;
};

type LocalFormatter = Intl.DateTimeFormat;

function validDate(value: Date | null | undefined): value is Date {
  return Boolean(value && Number.isFinite(value.getTime()));
}

function canonicalTimeZone(value: string): string | null {
  if (!value.trim()) return null;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function createLocalFormatter(timeZone: string): LocalFormatter {
  return new Intl.DateTimeFormat("en-US-u-ca-iso8601", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function localDateAt(instant: Date, formatter: LocalFormatter): LocalDate {
  const parts = formatter.formatToParts(instant);
  const value = (kind: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find(part => part.type === kind)?.value);
  return { year: value("year"), month: value("month"), day: value("day") };
}

function localTimeAt(
  instant: Date,
  formatter: LocalFormatter
): LocalDate & { hour: number; minute: number; second: number } {
  const parts = formatter.formatToParts(instant);
  const value = (kind: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find(part => part.type === kind)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second"),
  };
}

function serialFromLocalDate(value: LocalDate): number {
  return Math.trunc(Date.UTC(value.year, value.month - 1, value.day) / DAY_MS);
}

function localDateFromSerial(serial: number): LocalDate {
  const date = new Date(serial * DAY_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function calendarDateString(serial: number): string {
  const { year, month, day } = localDateFromSerial(serial);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(
    day
  ).padStart(2, "0")}`;
}

function weekdayForSerial(serial: number): number {
  return new Date(serial * DAY_MS).getUTCDay();
}

function dateOnlySerial(value: string): number | null {
  const match = DATE_ONLY.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.trunc(parsed.getTime() / DAY_MS);
}

function sourceLocalSerial(
  value: string | Date,
  formatter: LocalFormatter
): number | null {
  if (value instanceof Date) {
    return validDate(value)
      ? serialFromLocalDate(localDateAt(value, formatter))
      : null;
  }
  const dateOnly = dateOnlySerial(value);
  if (dateOnly !== null) return dateOnly;
  if (!ABSOLUTE_ISO.test(value)) return null;
  const instant = new Date(value);
  return validDate(instant)
    ? serialFromLocalDate(localDateAt(instant, formatter))
    : null;
}

/**
 * Converts a date-only source value to account-local midnight. Explicit ISO
 * timestamps retain their source instant. No Date constructor without a zone is
 * used, avoiding an accidental dependency on the cloud host time zone.
 */
function sourceInstant(
  value: string | Date,
  formatter: LocalFormatter
): Date | null {
  if (value instanceof Date) return validDate(value) ? new Date(value) : null;
  const serial = dateOnlySerial(value);
  if (serial !== null) {
    const date = localDateFromSerial(serial);
    return localDateTimeToInstant(date, 0, 0, formatter);
  }
  if (!ABSOLUTE_ISO.test(value)) return null;
  const instant = new Date(value);
  return validDate(instant) ? instant : null;
}

function sameLocalTime(
  observed: LocalDate & { hour: number; minute: number; second: number },
  date: LocalDate,
  hour: number,
  minute: number
): boolean {
  return (
    observed.year === date.year &&
    observed.month === date.month &&
    observed.day === date.day &&
    observed.hour === hour &&
    observed.minute === minute &&
    observed.second === 0
  );
}

/**
 * Maps account-local wall time to an instant by resolving the observed Intl
 * offset, rather than adding elapsed days. This remains correct across DST
 * offset changes. The intended windows are 05:00 and 00:00; if a locale ever
 * makes either wall time nonexistent, the planner fails safe rather than shifts
 * the client window.
 */
function localDateTimeToInstant(
  date: LocalDate,
  hour: number,
  minute: number,
  formatter: LocalFormatter
): Date | null {
  const targetUtc = Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    hour,
    minute,
    0
  );
  let candidate = targetUtc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const observed = localTimeAt(new Date(candidate), formatter);
    if (sameLocalTime(observed, date, hour, minute)) return new Date(candidate);
    const observedAsUtc = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second
    );
    candidate = targetUtc - (observedAsUtc - candidate);
  }
  const final = new Date(candidate);
  return sameLocalTime(localTimeAt(final, formatter), date, hour, minute)
    ? final
    : null;
}

function lastWednesdayOnOrBefore(serial: number): number {
  const daysSinceWednesday = (weekdayForSerial(serial) - WEDNESDAY + 7) % 7;
  return serial - daysSinceWednesday;
}

function plannerIssue(issue: CheckinPlannerIssue): CheckinPlannerResult {
  return { cycles: [], issue };
}

function buildCycle(
  contactId: string,
  cadence: "weekly" | "biweekly",
  timeZone: string,
  wednesdaySerial: number,
  formatter: LocalFormatter
): ExpectedCheckinCycle | null {
  const opened = localDateTimeToInstant(
    localDateFromSerial(wednesdaySerial),
    5,
    0,
    formatter
  );
  const due = localDateTimeToInstant(
    localDateFromSerial(wednesdaySerial + 1),
    0,
    0,
    formatter
  );
  if (!opened || !due || due.getTime() <= opened.getTime()) return null;

  const localWednesday = calendarDateString(wednesdaySerial);
  return {
    cycleId: `${contactId}:${localWednesday}`,
    contactId,
    cadence,
    timeZone,
    localWednesday,
    openedAt: opened.toISOString(),
    dueAt: due.toISOString(),
    expectedSurveyIds:
      cadence === "weekly" ? WEEKLY_SURVEY_IDS : BIWEEKLY_SURVEY_IDS,
  };
}

/**
 * Produces only recent expected cycle windows. It neither reads sources nor
 * marks a cycle missed/completed; source completion reconciliation belongs to
 * the caller. Cadence is an explicit input and is never inferred from a form.
 */
export function buildExpectedCycles(
  input: CheckinPlannerInput
): CheckinPlannerResult {
  if (input.eligibility !== "active") return { cycles: [] };
  if (input.cadence === "unknown") return plannerIssue("unverified_cadence");
  if (input.cadence === "monthly") {
    return plannerIssue("monthly_calendar_mapping_unverified");
  }
  if (input.cadence !== "weekly" && input.cadence !== "biweekly") {
    return plannerIssue("unverified_cadence");
  }

  const contactId = input.contactId.trim();
  if (!contactId || contactId.length > 191)
    return plannerIssue("invalid_contact_id");
  const timeZone = canonicalTimeZone(input.timeZone);
  if (!timeZone) return plannerIssue("invalid_time_zone");
  if (!validDate(input.monitoringStartedAt)) {
    return plannerIssue("invalid_monitoring_baseline");
  }
  const now = input.now ?? new Date();
  if (!validDate(now)) return plannerIssue("invalid_monitoring_baseline");

  const formatter = createLocalFormatter(timeZone);
  let lowerBound = new Date(input.monitoringStartedAt);
  if (input.startDate !== null && input.startDate !== undefined) {
    const start = sourceInstant(input.startDate, formatter);
    if (!start) return plannerIssue("invalid_client_start_date");
    if (start.getTime() > lowerBound.getTime()) lowerBound = start;
  }

  let anchorSerial: number | null = null;
  if (input.firstCheckinDate !== null && input.firstCheckinDate !== undefined) {
    anchorSerial = sourceLocalSerial(input.firstCheckinDate, formatter);
    if (anchorSerial === null)
      return plannerIssue("invalid_first_checkin_date");
    if (weekdayForSerial(anchorSerial) !== WEDNESDAY) {
      if (input.cadence === "biweekly") return plannerIssue("first_checkin_date_not_wednesday");
      // Weekly recurrence has no alternating phase to infer. Honor the start
      // bound and the confirmed Wednesday schedule, including Monday onboarding.
      anchorSerial += (WEDNESDAY - weekdayForSerial(anchorSerial) + 7) % 7;
    }
  }
  if (input.cadence === "biweekly" && anchorSerial === null) {
    return plannerIssue("invalid_first_checkin_date");
  }

  const nowSerial = serialFromLocalDate(localDateAt(now, formatter));
  const intervalDays = input.cadence === "weekly" ? 7 : 14;
  let candidateSerial: number;
  if (anchorSerial !== null) {
    const elapsedCalendarDays = nowSerial - anchorSerial;
    if (elapsedCalendarDays < 0) return { cycles: [] };
    candidateSerial =
      anchorSerial +
      Math.floor(elapsedCalendarDays / intervalDays) * intervalDays;
  } else {
    // An unanchored weekly schedule is still Wednesday-based. Its lower bound
    // prevents any schedule/history before the authoritative start/baseline.
    candidateSerial = lastWednesdayOnOrBefore(nowSerial);
  }

  const cycles: ExpectedCheckinCycle[] = [];
  while (cycles.length < MAX_EXPECTED_CYCLES) {
    const cycle = buildCycle(
      contactId,
      input.cadence,
      timeZone,
      candidateSerial,
      formatter
    );
    if (!cycle) return plannerIssue("unrepresentable_local_checkin_window");
    const openedAt = new Date(cycle.openedAt);
    if (openedAt.getTime() > now.getTime()) {
      candidateSerial -= intervalDays;
      continue;
    }
    if (anchorSerial !== null && candidateSerial < anchorSerial) break;
    if (openedAt.getTime() < lowerBound.getTime()) break;
    cycles.push(cycle);
    candidateSerial -= intervalDays;
  }

  return { cycles: cycles.reverse() };
}
