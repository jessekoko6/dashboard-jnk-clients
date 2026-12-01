import type { Cadence, CaseStatus, RiskLevel } from "@shared/retention";

export type CycleFact = {
  dueAt: Date;
  status: "scheduled" | "completed" | "missed" | "late" | "unknown";
};

export type EvidenceFact = {
  type: string;
  confirmed: boolean;
  at: Date;
  summary?: string;
};

export type RiskAssessment = {
  riskLevel: RiskLevel;
  reason: string;
  recommendedAction: string;
  confidence: "High" | "Medium" | "Low";
  pattern: "isolated" | "repeated" | "worsening" | "resolved" | "unknown";
  consecutiveMisses: number;
  escalationRequired: boolean;
  followUpDays: number | null;
};

const SERIOUS_INTENT = /\b(cancel(?:lation|ling)?|terminate|end (?:my|the) (?:membership|coaching)|serious complaint|formal complaint)\b/i;
const SERIOUS_CONCERN_TYPES = new Set([
  "serious_complaint",
  "cancellation_intent",
]);
const WORSENING_TYPES = new Set(["worsening_unresolved_concern", "serious_complaint"]);

export function consecutiveScheduledMisses(cycles: CycleFact[]): number {
  const outcomes = cycles
    .filter(cycle => cycle.status !== "scheduled" && cycle.status !== "unknown")
    .sort((a, b) => b.dueAt.getTime() - a.dueAt.getTime());

  let count = 0;
  for (const cycle of outcomes) {
    if (cycle.status !== "missed") break;
    count += 1;
  }
  return count;
}

export function hasConfirmedSeriousIntent(
  confirmedIntent: string | null | undefined,
  evidence: EvidenceFact[]
): boolean {
  return (
    Boolean(confirmedIntent?.trim() && SERIOUS_INTENT.test(confirmedIntent)) ||
    evidence.some(
      item => item.confirmed && SERIOUS_CONCERN_TYPES.has(item.type)
    )
  );
}

export function hasWorseningCorroboration(evidence: EvidenceFact[]): boolean {
  const confirmedWorsening = evidence.filter(
    item => item.confirmed && WORSENING_TYPES.has(item.type)
  );
  // A single ambiguous note cannot establish RED. Require independently dated,
  // human-confirmed signals before treating unresolved worsening as corroborated.
  return new Set(confirmedWorsening.map(item => item.at.toISOString().slice(0, 10))).size >= 2;
}

/**
 * Rules are deliberately conservative: schedule/source uncertainty is not a
 * negative client signal, one miss is not high risk, and renewal timing is not
 * an input. Human-confirmed serious concerns remain material after a late
 * completion or positive response.
 */
export function assessRetentionRisk(input: {
  cycles: CycleFact[];
  evidence: EvidenceFact[];
  confirmedIntent?: string | null;
  isResolved?: boolean;
  positiveEngagement?: boolean;
  cadence?: Cadence;
}): RiskAssessment {
  if (input.isResolved) {
    return {
      riskLevel: "GREEN",
      reason: "The coach recorded this case as resolved.",
      recommendedAction: "No additional follow-up is recommended unless new documented evidence arrives.",
      confidence: "High",
      pattern: "resolved",
      consecutiveMisses: 0,
      escalationRequired: false,
      followUpDays: null,
    };
  }

  const hasReliableOutcome = input.cycles.some(
    cycle => cycle.status === "completed" || cycle.status === "missed" || cycle.status === "late"
  );
  const misses = consecutiveScheduledMisses(input.cycles);
  const seriousIntent = hasConfirmedSeriousIntent(input.confirmedIntent, input.evidence);
  const worsening = hasWorseningCorroboration(input.evidence);

  if (seriousIntent || worsening) {
    return {
      riskLevel: "RED",
      reason: seriousIntent
        ? "A coach-confirmed serious complaint or cancellation intention is recorded."
        : "Multiple dated, coach-confirmed unresolved worsening concerns are recorded.",
      recommendedAction:
        "Head Coach review within one business day. Use only the documented concern in any coach-reviewed outreach.",
      confidence: "High",
      pattern: "worsening",
      consecutiveMisses: misses,
      escalationRequired: true,
      followUpDays: 1,
    };
  }

  if (!hasReliableOutcome) {
    return {
      riskLevel: "INSUFFICIENT DATA",
      reason: "No reliable scheduled outcome is recorded; schedule or source data needs verification.",
      recommendedAction:
        "Verify the client’s active schedule and source mapping before assessing retention risk. Do not treat missing activity as a miss.",
      confidence: "Low",
      pattern: "unknown",
      consecutiveMisses: 0,
      escalationRequired: false,
      followUpDays: null,
    };
  }

  if (misses >= 2) {
    return {
      riskLevel: "YELLOW",
      reason: `${misses} consecutive scheduled check-ins were missed.`,
      recommendedAction:
        "Review the dated check-in history and make one supportive coach outreach within 1–3 business days if no response or requested space is recorded.",
      confidence: "Medium",
      pattern: "repeated",
      consecutiveMisses: misses,
      escalationRequired: false,
      followUpDays: 3,
    };
  }

  if (misses === 1) {
    return {
      riskLevel: "GREEN",
      reason: "One scheduled check-in was missed; this alone is not a high-risk signal.",
      recommendedAction:
        "Monitor the next recorded cycle and verify any documented context before escalating.",
      confidence: "Low",
      pattern: "isolated",
      consecutiveMisses: 1,
      escalationRequired: false,
      followUpDays: null,
    };
  }

  if (input.positiveEngagement) {
    return {
      riskLevel: "GREEN",
      reason: "A recorded late completion or coach-documented response shows current engagement.",
      recommendedAction: "Continue normal coaching and retain any unrelated documented concerns for review.",
      confidence: "Medium",
      pattern: "resolved",
      consecutiveMisses: 0,
      escalationRequired: false,
      followUpDays: null,
    };
  }

  return {
    riskLevel: "GREEN",
    reason: "Recorded check-in outcomes do not currently meet a retention-risk threshold.",
    recommendedAction: "Continue normal coaching and reassess only when documented evidence changes.",
    confidence: "Medium",
    pattern: "isolated",
    consecutiveMisses: 0,
    escalationRequired: false,
    followUpDays: null,
  };
}

export type CycleTransition =
  | { kind: "apply"; status: "completed" | "missed" | "late" }
  | { kind: "duplicate"; status: "completed" | "missed" | "late" }
  | { kind: "conflict"; reason: string };

/** Preserve the outcome history: a completion after a recorded miss is late. */
export function reconcileCycleOutcome(
  current: "scheduled" | "completed" | "missed" | "late" | "unknown",
  incoming: "checkin_completed" | "checkin_missed"
): CycleTransition {
  if (incoming === "checkin_completed") {
    if (current === "completed" || current === "late") {
      return { kind: "duplicate", status: current };
    }
    if (current === "missed") return { kind: "apply", status: "late" };
    return { kind: "apply", status: "completed" };
  }

  if (current === "missed") return { kind: "duplicate", status: "missed" };
  if (current === "completed" || current === "late") {
    return {
      kind: "conflict",
      reason: "A missed outcome cannot replace an already recorded completion.",
    };
  }
  return { kind: "apply", status: "missed" };
}

export const FOLLOW_UP_STAGES = [
  "initial",
  "follow_up",
  "final_follow_up",
  "head_review",
] as const;
export type FollowUpStage = (typeof FOLLOW_UP_STAGES)[number];

export function followUpDueAt(
  stage: FollowUpStage,
  flaggedAt: Date,
  outreachAt?: Date | null
): Date | null {
  const base = stage === "initial" ? flaggedAt : outreachAt;
  if (!base) return null;
  const days: Record<FollowUpStage, number> = {
    initial: 1,
    follow_up: 3,
    final_follow_up: 7,
    head_review: 9,
  };
  return new Date(base.getTime() + days[stage] * 24 * 60 * 60 * 1000);
}

export function defaultCaseStatus(
  assessment: RiskAssessment,
  existing?: CaseStatus | null
): CaseStatus {
  if (existing === "Resolved" && assessment.riskLevel !== "RED") return "Resolved";
  if (assessment.riskLevel === "RED") return "Escalated";
  if (assessment.riskLevel === "YELLOW") return "Outreach required";
  if (assessment.pattern === "resolved") return "Improving";
  return "Newly flagged";
}
