import type { Cadence, CaseStatus, RiskLevel } from "@shared/retention";
import {
  assessRetentionRisk,
  type CycleFact,
  type EvidenceFact,
  type RiskAssessment,
} from "./rules";

export type LifecycleOverride = {
  /** Presence, including an explicit null, means a coach set the case due date. */
  manualFollowUpDue?: string | null;
  manualStatus?: CaseStatus;
  /** A durable fallback only for legacy Resolved rows without a recorded outcome. */
  resolvedAt?: string;
  /** New-episode-only permission to rearm old unique task rows after fresh outreach. */
  taskEpisodeStartedAt?: string;
  rearmableTaskStages?: string[];
};

export type ResolutionRecord = {
  at: Date;
  kind: string;
};

export type EpisodeIntervention = {
  at: Date;
  kind: string;
};

export function hasEpisodeStoppingIntervention(
  interventions: EpisodeIntervention[],
  episodeStartedAt: Date
): boolean {
  return interventions.some(
    item =>
      item.at.getTime() >= episodeStartedAt.getTime() &&
      ["response", "resolved"].includes(item.kind)
  );
}

function afterBoundary<T extends { at?: Date; dueAt?: Date }>(
  items: T[],
  boundary: Date | null,
  field: "at" | "dueAt"
): T[] {
  if (!boundary) return items;
  return items.filter(item => item[field]!.getTime() > boundary.getTime());
}

export function latestRecordedResolvedAt(records: ResolutionRecord[]): Date | null {
  const resolved = records
    .filter(record => record.kind === "resolved")
    .map(record => record.at)
    .sort((left, right) => right.getTime() - left.getTime());
  return resolved[0] ?? null;
}

function currentConfirmedIntent(
  evidence: EvidenceFact[],
  fallback: string | null | undefined,
  resolvedAt: Date | null
): string | null | undefined {
  if (!resolvedAt) return fallback;
  // updateLiveCase records explicit confirmed intent as dated coach evidence.
  // Do not reuse a pre-resolution free-text field to make a new RED episode.
  const datedIntent = evidence
    .filter(item => item.confirmed && item.type === "confirmed_intent" && item.summary?.trim())
    .sort((left, right) => right.at.getTime() - left.at.getTime())[0];
  return datedIntent?.summary ?? null;
}

export type CurrentEpisodeAssessmentInput = {
  caseStatus: CaseStatus | null | undefined;
  requestedSpace: boolean;
  resolvedAt: Date | null;
  cycles: CycleFact[];
  evidence: EvidenceFact[];
  interventions: EpisodeIntervention[];
  confirmedIntent?: string | null;
  cadence?: Cadence;
};

export type CurrentEpisodeAssessment = {
  assessment: RiskAssessment;
  resolvedAt: Date | null;
  cycles: CycleFact[];
  evidence: EvidenceFact[];
  interventions: EpisodeIntervention[];
  /** True only when a resolved case has new YELLOW/RED-quality dated facts. */
  opensNewEpisode: boolean;
};

/**
 * A resolved case is not permanently green. Risk is reassessed only from facts
 * dated after its latest recorded resolution, so old misses, concerns, and
 * responses cannot silently reopen it or suppress a later genuine episode.
 */
export function assessCurrentEpisode(
  input: CurrentEpisodeAssessmentInput
): CurrentEpisodeAssessment {
  const cycles = afterBoundary(input.cycles, input.resolvedAt, "dueAt");
  const evidence = afterBoundary(input.evidence, input.resolvedAt, "at");
  const interventions = afterBoundary(input.interventions, input.resolvedAt, "at");
  const assessment = assessRetentionRisk({
    cycles,
    evidence,
    confirmedIntent: currentConfirmedIntent(
      evidence,
      input.confirmedIntent,
      input.resolvedAt
    ),
    // The Resolved status is a human decision only until material *new* facts
    // meet an existing risk threshold. A single new miss remains GREEN.
    isResolved:
      input.caseStatus === "Resolved" &&
      (assessmentWouldQualifyForEpisode(cycles, evidence, input.confirmedIntent, input.resolvedAt, input.cadence) === false),
    positiveEngagement:
      cycles.some(item => item.status === "late" || item.status === "completed") ||
      interventions.some(item => item.kind === "response"),
    cadence: input.cadence,
  });
  const opensNewEpisode =
    input.caseStatus === "Resolved" &&
    !input.requestedSpace &&
    (assessment.riskLevel === "YELLOW" || assessment.riskLevel === "RED");

  return { assessment, resolvedAt: input.resolvedAt, cycles, evidence, interventions, opensNewEpisode };
}

/** Evaluate materiality without treating a resolved case itself as a risk input. */
function assessmentWouldQualifyForEpisode(
  cycles: CycleFact[],
  evidence: EvidenceFact[],
  confirmedIntent: string | null | undefined,
  resolvedAt: Date | null,
  cadence: Cadence | undefined
): boolean {
  const assessment = assessRetentionRisk({
    cycles,
    evidence,
    confirmedIntent: currentConfirmedIntent(evidence, confirmedIntent, resolvedAt),
    cadence,
  });
  return assessment.riskLevel === "YELLOW" || assessment.riskLevel === "RED";
}

export function parseLifecycleOverride(value: unknown): LifecycleOverride {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const result: LifecycleOverride = {};
  if (record.manualFollowUpDue === null) {
    result.manualFollowUpDue = null;
  } else if (typeof record.manualFollowUpDue === "string" && !Number.isNaN(new Date(record.manualFollowUpDue).getTime())) {
    result.manualFollowUpDue = new Date(record.manualFollowUpDue).toISOString();
  }
  if (typeof record.manualStatus === "string") result.manualStatus = record.manualStatus as CaseStatus;
  if (typeof record.resolvedAt === "string" && !Number.isNaN(new Date(record.resolvedAt).getTime())) {
    result.resolvedAt = new Date(record.resolvedAt).toISOString();
  }
  if (typeof record.taskEpisodeStartedAt === "string" && !Number.isNaN(new Date(record.taskEpisodeStartedAt).getTime())) {
    result.taskEpisodeStartedAt = new Date(record.taskEpisodeStartedAt).toISOString();
  }
  if (Array.isArray(record.rearmableTaskStages) && record.rearmableTaskStages.every(item => typeof item === "string")) {
    result.rearmableTaskStages = record.rearmableTaskStages.slice(0, 3);
  }
  return result;
}

export function hasManualFollowUpOverride(override: LifecycleOverride): boolean {
  return Object.prototype.hasOwnProperty.call(override, "manualFollowUpDue");
}

export function effectiveFollowUpDue(
  automaticDue: Date | null,
  override: LifecycleOverride
): Date | null {
  if (!hasManualFollowUpOverride(override)) return automaticDue;
  return override.manualFollowUpDue ? new Date(override.manualFollowUpDue) : null;
}

const RISK_WEIGHT: Record<RiskLevel, number> = {
  "INSUFFICIENT DATA": 0,
  GREEN: 0,
  YELLOW: 1,
  RED: 2,
};

export function materiallyHigherRisk(previous: RiskLevel, next: RiskLevel): boolean {
  return RISK_WEIGHT[next] > RISK_WEIGHT[previous];
}

export function clearEpisodeOverrides(override: LifecycleOverride): LifecycleOverride {
  const next = { ...override };
  delete next.manualFollowUpDue;
  delete next.manualStatus;
  delete next.taskEpisodeStartedAt;
  delete next.rearmableTaskStages;
  return next;
}

/** Build a bounded circular page from the two ordered database reads. */
export function fairCursorPage<T extends { id: string }>(input: {
  afterCursor: T[];
  wrapped: T[];
  limit: number;
}): { items: T[]; nextCursor: string | null } {
  const items = [...input.afterCursor, ...input.wrapped].slice(0, input.limit);
  return { items, nextCursor: items.at(-1)?.id ?? null };
}
