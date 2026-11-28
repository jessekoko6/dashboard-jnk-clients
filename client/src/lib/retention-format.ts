import type { CaseStatus, RiskLevel, SourceHealth } from "@shared/retention";

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function formatDate(
  value: string | null | undefined,
  fallback = "Not set"
) {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : dateFormatter.format(date);
}

export function formatDateTime(
  value: string | null | undefined,
  fallback = "Not available"
) {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? fallback
    : dateTimeFormatter.format(date);
}

export function dueLabel(value: string | null | undefined) {
  if (!value) return "No deadline";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No deadline";

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(date);
  due.setHours(0, 0, 0, 0);
  const days = Math.round((due.getTime() - today.getTime()) / 86_400_000);

  if (days < 0) return `${Math.abs(days)}d overdue`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due in ${days}d`;
}

export function isOverdue(value: string | null | undefined) {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  return date.getTime() < Date.now();
}

export function riskClass(risk: RiskLevel) {
  return {
    RED: "risk-red",
    YELLOW: "risk-yellow",
    GREEN: "risk-green",
    "INSUFFICIENT DATA": "risk-insufficient",
  }[risk];
}

export function statusClass(status: CaseStatus) {
  if (status === "Resolved") return "status-resolved";
  if (status === "Escalated") return "status-escalated";
  if (status === "Improving") return "status-improving";
  return "status-active";
}

export function sourceClass(status: SourceHealth["status"]) {
  return `source-${status.replaceAll("_", "-")}`;
}

export function tenureLabel(startDate: string | null) {
  if (!startDate) return "Unknown tenure";
  const start = new Date(startDate);
  if (Number.isNaN(start.getTime())) return "Unknown tenure";
  const months = Math.max(
    0,
    Math.floor((Date.now() - start.getTime()) / 2_629_746_000)
  );
  if (months < 1) return "First 30 days";
  if (months === 1) return "1 month";
  return `${months} months`;
}

export function renewalLabel(endDate: string | null) {
  if (!endDate) return "No end date";
  const end = new Date(endDate);
  if (Number.isNaN(end.getTime())) return "No end date";
  const days = Math.round((end.getTime() - Date.now()) / 86_400_000);
  if (days < 0) return "End date passed";
  if (days === 0) return "Ends today";
  return `Ends in ${days}d`;
}

export function errorText(
  error: unknown,
  fallback = "Something went wrong. Please try again."
) {
  return error instanceof Error && error.message ? error.message : fallback;
}
