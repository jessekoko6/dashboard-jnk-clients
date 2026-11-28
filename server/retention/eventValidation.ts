import type { Cadence } from "@shared/retention";

export const EVENT_CLOCK_SKEW_MS = 2 * 60 * 1000;

export interface EventClockInput {
  eventType: "client_updated" | "cycle_opened" | "checkin_completed" | "checkin_missed";
  occurredAt: string;
  dueAt?: string | null;
  openedAt?: string | null;
  submittedAt?: string | null;
}

export interface RecordedCycleClock {
  dueAt: Date;
  openedAt: Date;
  status?: string;
}

function timestamp(value: string | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const result = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(result) ? result : null;
}

/** Returns a safe configuration error, never client identifiers or upstream payloads. */
export function eventChronologyIssue(
  input: EventClockInput,
  cycle?: RecordedCycleClock | null,
  now = new Date()
): string | null {
  const occurred = timestamp(input.occurredAt);
  const incomingDue = timestamp(input.dueAt);
  const incomingOpened = timestamp(input.openedAt);
  const due = cycle ? timestamp(cycle.dueAt) : incomingDue;
  const opened = cycle ? timestamp(cycle.openedAt) : incomingOpened;
  const submitted = timestamp(input.submittedAt);
  const latest = now.getTime() + EVENT_CLOCK_SKEW_MS;
  if (occurred === null) return "A valid source occurrence timestamp is required.";
  if (occurred > latest) return "Source occurrence time is in the future.";
  if (input.dueAt && incomingDue === null) return "The cycle due time is invalid.";
  if (input.openedAt && incomingOpened === null) return "The cycle opening time is invalid.";
  if (input.submittedAt && submitted === null) return "The submission time is invalid.";
  if (cycle && incomingDue !== null && incomingDue !== due) return "The event due time conflicts with its recorded cycle.";
  if (cycle && incomingOpened !== null && Math.abs(incomingOpened - (opened ?? 0)) > EVENT_CLOCK_SKEW_MS) return "The event opening time conflicts with its recorded cycle.";
  if (opened !== null && due !== null && opened >= due) return "The check-in window must open before its deadline.";
  if (opened !== null && opened > latest) return "The cycle opening time is in the future.";
  if (opened !== null && occurred + EVENT_CLOCK_SKEW_MS < opened) return "The event occurred before the check-in window opened.";
  if (submitted !== null) {
    if (submitted > latest || submitted > occurred + EVENT_CLOCK_SKEW_MS) return "The submission timestamp is later than the source event or current time.";
    if (opened !== null && submitted + EVENT_CLOCK_SKEW_MS < opened) return "The submission timestamp precedes the recorded check-in window.";
  }
  if (input.eventType === "checkin_missed") {
    if (due === null) return "A verified cycle deadline is required for a missed outcome.";
    if (due > latest || due > occurred + EVENT_CLOCK_SKEW_MS) return "A check-in cannot be marked missed before its deadline.";
  }
  if (input.eventType === "checkin_completed" && cycle?.status === "missed" && due !== null && due > latest) {
    return "A future cycle cannot have a missed-to-late transition.";
  }
  return null;
}

const WEEKLY_SURVEYS = new Set(["6ZP86gKH2fzZ1K1ijBHM", "LCAGRctakc2OvaUUhXm1"]);
const BIWEEKLY_SURVEYS = new Set(["sbZ92lskISzzgIpTNBAs"]);

/** Survey design does not establish cadence; cadence comes from the current source schedule. */
export function surveyFamilyIssue(cadence: Cadence, surveyId: string | null | undefined): string | null {
  if (cadence === "monthly") return "Monthly results require the existing monthly send mapping to be verified and configured.";
  if (cadence === "unknown") return "A verified current check-in cadence is required.";
  if (!surveyId) return "A mapped survey ID is required for a result outcome.";
  if (cadence === "weekly" && !WEEKLY_SURVEYS.has(surveyId)) return "The survey is not an approved weekly check-in version.";
  if (cadence === "biweekly" && !BIWEEKLY_SURVEYS.has(surveyId)) return "The survey is not the approved biweekly check-in version.";
  return null;
}

export function interchangeableSurveyFamily(cadence: Cadence, left: string, right: string): boolean {
  if (left === right) return surveyFamilyIssue(cadence, left) === null;
  return cadence === "weekly" && WEEKLY_SURVEYS.has(left) && WEEKLY_SURVEYS.has(right);
}
