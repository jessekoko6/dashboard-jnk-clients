import { addCalendarDays, calendarDaysBetween } from "@shared/calendarDates";

/**
 * Owner-approved group calls only. Do not infer other meetings.
 * Facebook Live is out of scope and is not in this list.
 * A date on the schedule with no Zoom instance did not occur and is not a miss.
 */
export const ZOOM_TIME_ZONE = "America/New_York";

export type ZoomSeries = {
  meetingId: string;
  label: string;
  /** 0 Sunday … 6 Saturday, in America/New_York. */
  weekday: number;
  hour: number;
  minute: number;
  intervalWeeks: 1 | 2;
  /** Local calendar date that fixes the biweekly phase. */
  anchorDate: string;
};

export const ZOOM_GROUP_CALLS: readonly ZoomSeries[] = [
  {
    meetingId: "83553279771",
    label: "Training",
    weekday: 3,
    hour: 18,
    minute: 0,
    intervalWeeks: 1,
    anchorDate: "2026-11-11",
  },
  {
    meetingId: "84934891254",
    label: "Support",
    weekday: 6,
    hour: 9,
    minute: 0,
    intervalWeeks: 2,
    anchorDate: "2026-11-14",
  },
  {
    meetingId: "89641808881",
    label: "Nutrition 13:00",
    weekday: 2,
    hour: 13,
    minute: 0,
    intervalWeeks: 2,
    anchorDate: "2026-11-17",
  },
  {
    meetingId: "88248129017",
    label: "Nutrition 19:00",
    weekday: 2,
    hour: 19,
    minute: 0,
    intervalWeeks: 2,
    anchorDate: "2026-11-17",
  },
];

export const ZOOM_MEETING_ALLOWLIST: ReadonlySet<string> = new Set(
  ZOOM_GROUP_CALLS.map(series => series.meetingId)
);

export function seriesByMeetingId(meetingId: string): ZoomSeries | null {
  return ZOOM_GROUP_CALLS.find(series => series.meetingId === meetingId) ?? null;
}

export function isAllowlistedMeeting(meetingId: string): boolean {
  return ZOOM_MEETING_ALLOWLIST.has(meetingId);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function easternParts(instant: Date): { date: string; weekday: number; minutes: number } | null {
  if (Number.isNaN(instant.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ZOOM_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? "";
  const weekday = WEEKDAYS.indexOf(value("weekday") as (typeof WEEKDAYS)[number]);
  const hour = Number(value("hour"));
  const minute = Number(value("minute"));
  if (weekday < 0 || !Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return { date: `${value("year")}-${value("month")}-${value("day")}`, weekday, minutes: hour * 60 + minute };
}

export function easternDate(instant: Date): string | null {
  return easternParts(instant)?.date ?? null;
}

export function isAnchoredDate(series: ZoomSeries, date: string): boolean {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (weekday !== series.weekday) return false;
  const delta = calendarDaysBetween(series.anchorDate, date);
  if (delta % 7 !== 0) return false;
  const weeks = delta / 7;
  return ((weeks % series.intervalWeeks) + series.intervalWeeks) % series.intervalWeeks === 0;
}

/**
 * Returns the local call date when this start time is the scheduled slot.
 * Off-phase weeks and far-off clock times are not that call.
 */
export function heldCallFromStart(series: ZoomSeries, startIso: string): { callDate: string } | null {
  const local = easternParts(new Date(startIso));
  if (!local || !isAnchoredDate(series, local.date)) return null;
  const drift = local.minutes - (series.hour * 60 + series.minute);
  if (drift < -90 || drift > 180) return null;
  return { callDate: local.date };
}

export function anchoredDates(series: ZoomSeries, fromDate: string, toDate: string): string[] {
  const dates: string[] = [];
  for (let date = fromDate; date <= toDate; date = addCalendarDays(date, 1)) {
    if (isAnchoredDate(series, date)) dates.push(date);
  }
  return dates;
}

/** An anchored date with no provider instance is not a missed call. */
export function missesForUnheldDates(unheldDates: readonly string[]): readonly string[] {
  void unheldDates;
  return [];
}
