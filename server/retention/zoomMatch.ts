export type Attendance = "yes" | "no" | "unknown";

export type ReportRow = {
  email: string | null;
  admitted: boolean;
};

/** Trim and lowercase only. Plus-tags and display names are not identity. */
export function normalizeReportEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254 || /\s/.test(email)) return null;
  const parts = email.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]?.includes(".")) return null;
  return email;
}

/**
 * Yes only on one exact active-client email with an admitted row.
 * No only when the report is complete, someone was admitted, and every row
 * belongs to exactly one other active client. Blank or unknown emails block No.
 * An empty report is unknown, not a room full of absences.
 */
export function classifyAttendance(input: {
  complete: boolean;
  rows: ReportRow[];
  clientEmail: string | null;
  activeEmailCounts: ReadonlyMap<string, number>;
}): Attendance {
  if (!input.complete) return "unknown";
  const email = normalizeReportEmail(input.clientEmail);
  if (!email || input.activeEmailCounts.get(email) !== 1) return "unknown";
  if (input.rows.some(row => row.admitted && row.email === email)) return "yes";
  if (input.rows.some(row => row.email === email)) return "unknown";
  if (!input.rows.some(row => row.admitted)) return "unknown";
  const unverified = input.rows.some(row => !row.email || input.activeEmailCounts.get(row.email) !== 1);
  if (unverified) return "unknown";
  return "no";
}

/** Several instances of the same slot: any yes wins, any unknown blocks no. */
export function mergeAttendance(outcomes: readonly Attendance[]): Attendance {
  if (!outcomes.length || outcomes.includes("unknown")) return "unknown";
  if (outcomes.includes("yes")) return "yes";
  return "no";
}
