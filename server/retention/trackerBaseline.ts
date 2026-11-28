import {
  deriveSourceCoachId,
  HEAD_ONLY_UNASSIGNED_COACH_ID,
} from "../integrations/ghl";

export const TRACKER_COACH_BASELINE_SETTINGS_KEY = "tracker_coach_baseline";
export const TRACKER_COACH_BASELINE_SOURCE = "client_tracker_baseline" as const;

export type TrackerCoachBaselineEntry = {
  label: string;
  source: typeof TRACKER_COACH_BASELINE_SOURCE;
};

export type TrackerCoachBaselineSetting = {
  importedAt: string;
  spreadsheetId: string;
  mapping: Record<string, TrackerCoachBaselineEntry>;
};

export type TrackerClientRecord = {
  email: string;
  coachLabel: string;
};

export type TrackerSheetParseCounts = {
  rowsRead: number;
  activeRows: number;
  nonActiveRows: number;
  blankCoachRows: number;
  invalidEmailRows: number;
  duplicateEmailRows: number;
};

export type TrackerSheetParseResult = {
  records: TrackerClientRecord[];
  counts: TrackerSheetParseCounts;
};

export type CurrentGhlClient = {
  clientId: string;
  contactId: string;
  email: string | null;
  eligibility: string;
  coachId: string;
  sourceSnapshot: unknown;
};

export type TrackerBaselinePlanItem = {
  clientId: string;
  contactId: string;
  coachLabel: string;
};

export type TrackerBaselinePlan = {
  items: TrackerBaselinePlanItem[];
  counts: {
    ghlRowsRead: number;
    matched: number;
    skipped: {
      unmatchedEmail: number;
      duplicateGhlEmail: number;
      nonCurrentGhl: number;
      explicitGhlCoach: number;
    };
    conflicts: number;
  };
};

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/** Deliberately performs no alias, plus-address, domain, or Unicode rewrite. */
export function canonicalTrackerEmail(value: unknown): string | null {
  const candidate = text(value);
  return candidate && candidate.length <= 320 ? candidate.toLowerCase() : null;
}

function headerKey(value: unknown): string {
  return (text(value) ?? "").toLowerCase().replace(/[\s_-]+/g, "");
}

function coachLabel(value: unknown): string | null {
  const candidate = text(value);
  return candidate && candidate.length <= 160 ? candidate : null;
}

function isActiveStatus(value: unknown): boolean {
  return text(value)?.toLowerCase() === "active";
}

/**
 * Parses only the three authorized tracker columns. The returned records never
 * include a client name or any other spreadsheet field.
 */
export function parseClientTrackerValues(
  values: unknown
): TrackerSheetParseResult {
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    !Array.isArray(values[0])
  ) {
    throw new Error("The authorized tracker sheet has no readable header row.");
  }

  const header = values[0] as unknown[];
  const emailIndex = header.findIndex(value => headerKey(value) === "email");
  const coachesIndex = header.findIndex(
    value => headerKey(value) === "coaches"
  );
  const statusIndex = header.findIndex(value => headerKey(value) === "status");
  if (emailIndex < 0 || coachesIndex < 0 || statusIndex < 0) {
    throw new Error(
      "The authorized tracker sheet must contain Email, Coaches, and Status headers."
    );
  }

  const counts: TrackerSheetParseCounts = {
    rowsRead: Math.max(0, values.length - 1),
    activeRows: 0,
    nonActiveRows: 0,
    blankCoachRows: 0,
    invalidEmailRows: 0,
    duplicateEmailRows: 0,
  };
  const candidates: TrackerClientRecord[] = [];

  for (const rawRow of values.slice(1)) {
    if (!Array.isArray(rawRow)) {
      counts.invalidEmailRows += 1;
      continue;
    }
    if (!isActiveStatus(rawRow[statusIndex])) {
      counts.nonActiveRows += 1;
      continue;
    }
    counts.activeRows += 1;
    const email = canonicalTrackerEmail(rawRow[emailIndex]);
    if (!email) {
      counts.invalidEmailRows += 1;
      continue;
    }
    const label = coachLabel(rawRow[coachesIndex]);
    if (!label) {
      counts.blankCoachRows += 1;
      continue;
    }
    candidates.push({ email, coachLabel: label });
  }

  const byEmail = new Map<string, TrackerClientRecord[]>();
  for (const candidate of candidates) {
    const group = byEmail.get(candidate.email) ?? [];
    group.push(candidate);
    byEmail.set(candidate.email, group);
  }

  const records: TrackerClientRecord[] = [];
  for (const group of byEmail.values()) {
    if (group.length !== 1) {
      counts.duplicateEmailRows += group.length;
      continue;
    }
    records.push(group[0]!);
  }
  return { records, counts };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The roster import marks its own source snapshot; anything else is not current roster evidence. */
export function isCurrentGhlSnapshot(value: unknown): boolean {
  return asObject(value)?.source === "ghl";
}

/**
 * An explicit GHL owner is authoritative. Existing roster snapshots before the
 * fallback feature used sourceOwnerId; newer snapshots additionally carry
 * coachOrigin. Both are recognized without asking GHL again.
 */
export function hasExplicitGhlCoach(client: CurrentGhlClient): boolean {
  const snapshot = asObject(client.sourceSnapshot);
  const origin = asObject(snapshot?.coachOrigin);
  if (origin?.origin === "ghl") return true;
  if (origin?.origin === TRACKER_COACH_BASELINE_SOURCE) return false;
  if (snapshot?.sourceOwnerId && typeof snapshot.sourceOwnerId === "string")
    return true;
  return client.coachId !== HEAD_ONLY_UNASSIGNED_COACH_ID;
}

/**
 * Joins exact trimmed/lowercased emails only. Client names are not accepted as
 * an input and cannot participate in matching. A client with any explicit GHL
 * owner remains GHL-authoritative even when the tracker carries a different label.
 */
export function planTrackerCoachBaseline(
  trackerRecords: TrackerClientRecord[],
  ghlClients: CurrentGhlClient[]
): TrackerBaselinePlan {
  const byGhlEmail = new Map<string, CurrentGhlClient[]>();
  for (const client of ghlClients) {
    const email = canonicalTrackerEmail(client.email);
    if (!email) continue;
    const group = byGhlEmail.get(email) ?? [];
    group.push(client);
    byGhlEmail.set(email, group);
  }

  const plan: TrackerBaselinePlan = {
    items: [],
    counts: {
      ghlRowsRead: ghlClients.length,
      matched: 0,
      skipped: {
        unmatchedEmail: 0,
        duplicateGhlEmail: 0,
        nonCurrentGhl: 0,
        explicitGhlCoach: 0,
      },
      conflicts: 0,
    },
  };

  for (const tracker of trackerRecords) {
    const matches = byGhlEmail.get(tracker.email) ?? [];
    if (matches.length === 0) {
      plan.counts.skipped.unmatchedEmail += 1;
      continue;
    }
    if (matches.length !== 1) {
      plan.counts.skipped.duplicateGhlEmail += 1;
      continue;
    }

    const client = matches[0]!;
    if (
      client.eligibility !== "active" ||
      !isCurrentGhlSnapshot(client.sourceSnapshot)
    ) {
      plan.counts.skipped.nonCurrentGhl += 1;
      continue;
    }

    plan.counts.matched += 1;
    if (hasExplicitGhlCoach(client)) {
      plan.counts.skipped.explicitGhlCoach += 1;
      if (client.coachId !== deriveSourceCoachId(tracker.coachLabel)) {
        plan.counts.conflicts += 1;
      }
      continue;
    }

    plan.items.push({
      clientId: client.clientId,
      contactId: client.contactId,
      coachLabel: tracker.coachLabel,
    });
  }

  return plan;
}

export function makeTrackerCoachBaselineSetting(
  items: TrackerBaselinePlanItem[],
  importedAt: Date,
  spreadsheetId: string
): TrackerCoachBaselineSetting {
  const mapping: Record<string, TrackerCoachBaselineEntry> = {};
  for (const item of items) {
    if (
      !item.contactId ||
      item.contactId.length > 191 ||
      mapping[item.contactId]
    ) {
      throw new Error(
        "The tracker baseline contains an invalid or duplicate GHL contact identity."
      );
    }
    const label = coachLabel(item.coachLabel);
    if (!label)
      throw new Error("The tracker baseline contains an invalid coach label.");
    mapping[item.contactId] = { label, source: TRACKER_COACH_BASELINE_SOURCE };
  }
  return { importedAt: importedAt.toISOString(), spreadsheetId, mapping };
}

/** Parses a retained baseline defensively before a later GHL sync uses it. */
export function parseTrackerCoachBaseline(
  value: unknown
): TrackerCoachBaselineSetting | null {
  const setting = asObject(value);
  if (
    !setting ||
    typeof setting.importedAt !== "string" ||
    typeof setting.spreadsheetId !== "string"
  ) {
    return null;
  }
  const rawMapping = asObject(setting.mapping);
  if (!rawMapping) return null;

  const mapping: Record<string, TrackerCoachBaselineEntry> = {};
  for (const [contactId, entry] of Object.entries(rawMapping)) {
    const parsed = asObject(entry);
    const label = coachLabel(parsed?.label);
    if (
      !contactId ||
      contactId.length > 191 ||
      !label ||
      parsed?.source !== TRACKER_COACH_BASELINE_SOURCE
    ) {
      return null;
    }
    mapping[contactId] = { label, source: TRACKER_COACH_BASELINE_SOURCE };
  }
  return {
    importedAt: setting.importedAt,
    spreadsheetId: setting.spreadsheetId,
    mapping,
  };
}
