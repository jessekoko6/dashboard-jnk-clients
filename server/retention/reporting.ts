import type { ReportMetric, RetentionCase } from "@shared/retention";

/**
 * The reporting calculator deliberately accepts plain source facts rather than a
 * database handle. This keeps denominator and chronology rules testable and
 * prevents a missing outcome record from being represented as a zero outcome.
 */
export type ReportingCase = Pick<
  RetentionCase,
  | "id"
  | "riskLevel"
  | "flaggedAt"
  | "startDate"
  | "coachId"
  | "coachName"
  | "barrier"
  | "assessmentSource"
>;

export type ReportingIntervention = {
  caseId: string;
  at: Date | string;
  kind: string;
};

export type ReportingOutcome = {
  caseId: string;
  kind: string;
  confirmed: boolean;
  occurredAt: Date | string;
};

export type ReportingTask = {
  caseId: string;
  state: string;
};

export type ReportingFacts = {
  cases: readonly ReportingCase[];
  /** Undefined means the source was not available; an empty array is a completed empty query. */
  interventions?: readonly ReportingIntervention[];
  /** Undefined means outcome history was not available; an empty array means none is recorded. */
  outcomes?: readonly ReportingOutcome[];
  /** Undefined means task history was not available; an empty array means no task records exist. */
  tasks?: readonly ReportingTask[];
};

type Dated<T> = { item: T; at: number };

const AT_RISK_LEVELS = new Set(["YELLOW", "RED"]);
const MEASURED_OUTCOME_KINDS = new Set([
  "reengaged",
  "renewed",
  "cancelled",
  "resolved",
  "false_positive",
]);
const DISPOSITION_OUTCOME_KINDS = new Set(["renewed", "cancelled"]);
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function timeOf(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function dated<T>(items: readonly T[], value: (item: T) => Date | string): Dated<T>[] {
  return items
    .flatMap(item => {
      const at = timeOf(value(item));
      return at === null ? [] : [{ item, at }];
    })
    .sort((left, right) => left.at - right.at);
}

function uniqueCaseIds(items: Iterable<{ caseId: string }>): Set<string> {
  const result = new Set<string>();
  for (const item of items) result.add(item.caseId);
  return result;
}

function unavailable(label: string, explanation: string): ReportMetric {
  return { label, value: null, explanation };
}

function roundedPercent(numerator: number, denominator: number): number {
  return Math.round((numerator / denominator) * 100);
}

function percentMetric(
  label: string,
  numerator: number,
  denominator: number,
  explanation: string,
  unavailableExplanation: string
): ReportMetric {
  if (!denominator) return unavailable(label, unavailableExplanation);
  return {
    label,
    value: roundedPercent(numerator, denominator),
    denominator,
    unit: "%",
    explanation: `${numerator} of ${denominator} ${explanation}`,
  };
}

function isConfirmedBarrier(caseFact: ReportingCase): boolean {
  const barrier = caseFact.barrier.trim();
  const normalized = barrier.toLowerCase();
  return (
    caseFact.assessmentSource === "coach-confirmed" &&
    Boolean(barrier) &&
    !normalized.startsWith("unknown") &&
    !normalized.startsWith("insufficient")
  );
}

/**
 * A post-intervention outcome requires a strictly earlier recorded outreach.
 * Equal timestamps are intentionally not inferred to be ordered.
 */
function outcomeCasesAfterOutreach(
  outcomes: readonly ReportingOutcome[],
  interventions: readonly ReportingIntervention[],
  eligibleCaseIds: ReadonlySet<string>,
  allowedKinds: ReadonlySet<string>
): Set<string> {
  const outreachByCase = new Map<string, number[]>();
  for (const intervention of dated(interventions, item => item.at)) {
    if (
      intervention.item.kind === "outreach" &&
      eligibleCaseIds.has(intervention.item.caseId)
    ) {
      outreachByCase.set(intervention.item.caseId, [
        ...(outreachByCase.get(intervention.item.caseId) ?? []),
        intervention.at,
      ]);
    }
  }

  const result = new Set<string>();
  for (const outcome of dated(outcomes, item => item.occurredAt)) {
    if (
      !outcome.item.confirmed ||
      !eligibleCaseIds.has(outcome.item.caseId) ||
      !allowedKinds.has(outcome.item.kind)
    ) {
      continue;
    }
    if ((outreachByCase.get(outcome.item.caseId) ?? []).some(at => at < outcome.at)) {
      result.add(outcome.item.caseId);
    }
  }
  return result;
}

function earlyCancellationCases(
  casesById: ReadonlyMap<string, ReportingCase>,
  outcomes: readonly ReportingOutcome[]
): Array<{ caseId: string; elapsedDays: number }> {
  const earliestByCase = new Map<string, number>();
  for (const outcome of dated(outcomes, item => item.occurredAt)) {
    if (!outcome.item.confirmed || outcome.item.kind !== "cancelled") continue;
    const caseFact = casesById.get(outcome.item.caseId);
    const startedAt = caseFact ? timeOf(caseFact.startDate) : null;
    if (startedAt === null || outcome.at < startedAt) continue;
    if (!earliestByCase.has(outcome.item.caseId)) {
      earliestByCase.set(outcome.item.caseId, outcome.at - startedAt);
    }
  }
  return Array.from(earliestByCase, ([caseId, elapsed]) => ({
    caseId,
    elapsedDays: elapsed / MS_PER_DAY,
  }));
}

/**
 * Produces only measures whose numerator and denominator are present in the
 * supplied source facts. Current risk and workload are inventories; outcome
 * rates are restricted to valid at-risk cases with ordered records.
 */
export function buildRetentionReport(facts: ReportingFacts): ReportMetric[] {
  const cases = Array.from(
    new Map(facts.cases.map(caseFact => [caseFact.id, caseFact])).values()
  );
  const casesById = new Map(cases.map(caseFact => [caseFact.id, caseFact]));
  const totalCases = cases.length;
  const validAtRiskCases = new Set(
    cases
      .filter(
        caseFact =>
          AT_RISK_LEVELS.has(caseFact.riskLevel) && timeOf(caseFact.flaggedAt) !== null
      )
      .map(caseFact => caseFact.id)
  );

  const reports: ReportMetric[] = [
    {
      label: "Recorded cases",
      value: totalCases,
      denominator: totalCases,
      unit: "cases",
      explanation: "Current monitored cases in the authorized scope, including baseline GREEN and INSUFFICIENT DATA assessments.",
    },
    ...(["RED", "YELLOW", "GREEN", "INSUFFICIENT DATA"] as const).map(riskLevel => ({
      label: `Current ${riskLevel} risk`,
      value: cases.filter(caseFact => caseFact.riskLevel === riskLevel).length,
      denominator: totalCases,
      unit: "cases",
      explanation: "Current recorded assessment inventory; this is not an outcome rate.",
    })),
    {
      label: "Flagged at-risk alert workload",
      value: validAtRiskCases.size,
      denominator: totalCases,
      unit: "cases",
      explanation: "Validly dated YELLOW or RED current cases requiring an at-risk review; GREEN and INSUFFICIENT DATA baseline cases are excluded.",
    },
  ];

  if (facts.interventions === undefined || facts.outcomes === undefined) {
    reports.push(
      unavailable(
        "At-risk re-engagement after documented outreach",
        "Unavailable because intervention or outcome history was not provided."
      ),
      unavailable(
        "At-risk renewals after documented outreach",
        "Unavailable because intervention or outcome history was not provided."
      ),
      unavailable(
        "At-risk cancellations after documented outreach",
        "Unavailable because intervention or outcome history was not provided."
      )
    );
  } else {
    const measuredOutcomeCases = outcomeCasesAfterOutreach(
      facts.outcomes,
      facts.interventions,
      validAtRiskCases,
      MEASURED_OUTCOME_KINDS
    );
    const reengagedCases = outcomeCasesAfterOutreach(
      facts.outcomes,
      facts.interventions,
      validAtRiskCases,
      new Set(["reengaged"])
    );
    const dispositionCases = outcomeCasesAfterOutreach(
      facts.outcomes,
      facts.interventions,
      validAtRiskCases,
      DISPOSITION_OUTCOME_KINDS
    );
    const renewedCases = outcomeCasesAfterOutreach(
      facts.outcomes,
      facts.interventions,
      validAtRiskCases,
      new Set(["renewed"])
    );
    const cancelledAfterInterventionCases = outcomeCasesAfterOutreach(
      facts.outcomes,
      facts.interventions,
      validAtRiskCases,
      new Set(["cancelled"])
    );

    reports.push(
      percentMetric(
        "At-risk re-engagement after documented outreach",
        reengagedCases.size,
        measuredOutcomeCases.size,
        "valid at-risk cases have an explicit measured outcome recorded after earlier outreach. A response alone is not counted as re-engagement.",
        "Unavailable until a valid at-risk case has recorded outreach and an explicit post-outreach measured outcome."
      ),
      percentMetric(
        "At-risk renewals after documented outreach",
        renewedCases.size,
        dispositionCases.size,
        "valid at-risk cases have a recorded post-outreach renewal or cancellation disposition.",
        "Unavailable until a valid at-risk case has a recorded renewal or cancellation after earlier outreach."
      ),
      percentMetric(
        "At-risk cancellations after documented outreach",
        cancelledAfterInterventionCases.size,
        dispositionCases.size,
        "valid at-risk cases have a recorded post-outreach renewal or cancellation disposition.",
        "Unavailable until a valid at-risk case has a recorded renewal or cancellation after earlier outreach."
      )
    );
  }

  const confirmedBarriers = cases.filter(isConfirmedBarrier);
  if (!confirmedBarriers.length) {
    reports.push(
      unavailable(
        "Confirmed barrier frequencies",
        "Unavailable until a coach-confirmed case includes a supported barrier other than Unknown or insufficient evidence."
      )
    );
  } else {
    const barrierCounts = new Map<string, number>();
    for (const caseFact of confirmedBarriers) {
      barrierCounts.set(caseFact.barrier.trim(), (barrierCounts.get(caseFact.barrier.trim()) ?? 0) + 1);
    }
    for (const [barrier, count] of Array.from(barrierCounts).sort(
      ([leftBarrier, leftCount], [rightBarrier, rightCount]) =>
        rightCount - leftCount || leftBarrier.localeCompare(rightBarrier)
    )) {
      reports.push({
        label: `Confirmed barrier frequency: ${barrier}`,
        value: count,
        denominator: confirmedBarriers.length,
        unit: "cases",
        explanation: "Frequency among current cases with a coach-confirmed supported barrier.",
      });
    }
  }

  if (facts.outcomes === undefined) {
    for (const threshold of [30, 60, 90]) {
      reports.push(
        unavailable(
          `Documented cancellations within first ${threshold} days`,
          "Unavailable because confirmed outcome history was not provided."
        )
      );
    }
  } else {
    const cancellations = earlyCancellationCases(casesById, facts.outcomes);
    for (const threshold of [30, 60, 90]) {
      reports.push(
        percentMetric(
          `Documented cancellations within first ${threshold} days`,
          cancellations.filter(item => item.elapsedDays <= threshold).length,
          cancellations.length,
          "documented cancellation cases have a known start date. This describes recorded cancellation timing, not a cancellation rate for all clients.",
          "Unavailable until a confirmed cancellation has both an ordered recorded outcome time and a known client start date."
        )
      );
    }
  }

  reports.push(
    unavailable(
      "Coach outcome pattern",
      "Unavailable: current records do not provide a complete, comparable outcome-observation denominator by coach; no coach comparison is inferred from missing outcomes."
    ),
    unavailable(
      "Tenure outcome pattern",
      "Unavailable: the current source facts do not provide a complete comparable outcome-observation cohort by tenure; early cancellation timing is shown separately only when recorded."
    ),
    unavailable(
      "Seasonal outcome pattern",
      "Unavailable: the current source facts do not provide a complete comparable outcome-observation cohort by time of year."
    )
  );

  if (facts.outcomes === undefined) {
    reports.push(
      unavailable(
        "Human-confirmed false positives",
        "Unavailable because human-review outcome history was not provided."
      )
    );
  } else {
    const reviewedCaseIds = new Set(
      cases
        .filter(caseFact => caseFact.assessmentSource === "coach-confirmed")
        .map(caseFact => caseFact.id)
    );
    for (const outcome of facts.outcomes) {
      if (outcome.confirmed && casesById.has(outcome.caseId)) {
        reviewedCaseIds.add(outcome.caseId);
      }
    }
    const falsePositiveCaseIds = new Set(
      facts.outcomes
        .filter(
          outcome =>
            outcome.confirmed &&
            outcome.kind === "false_positive" &&
            reviewedCaseIds.has(outcome.caseId)
        )
        .map(outcome => outcome.caseId)
    );
    reports.push(
      percentMetric(
        "Human-confirmed false positives",
        falsePositiveCaseIds.size,
        reviewedCaseIds.size,
        "uniquely reviewed cases have an explicit human-confirmed false-positive outcome; duplicate outcome rows do not increase either count.",
        "Unavailable until at least one uniquely identified case has human-review evidence."
      )
    );
  }

  if (facts.interventions === undefined) {
    reports.push(
      unavailable(
        "Recorded intervention workload",
        "Unavailable because intervention history was not provided."
      )
    );
  } else {
    const recordedInterventions = dated(facts.interventions, item => item.at).filter(
      intervention => casesById.has(intervention.item.caseId)
    );
    reports.push({
      label: "Recorded intervention workload",
      value: recordedInterventions.length,
      denominator: uniqueCaseIds(recordedInterventions.map(item => item.item)).size,
      unit: "interventions",
      explanation: "Timestamped coach intervention records in the authorized current-case scope.",
    });
  }

  if (facts.tasks === undefined) {
    reports.push(
      unavailable(
        "Open follow-up workload",
        "Unavailable because follow-up task history was not provided."
      )
    );
  } else {
    const recordedTasks = facts.tasks.filter(task => casesById.has(task.caseId));
    reports.push({
      label: "Open follow-up workload",
      value: recordedTasks.filter(task => task.state === "open").length,
      denominator: recordedTasks.length,
      unit: "tasks",
      explanation: "Open internal follow-up tasks among all recorded follow-up tasks in the authorized current-case scope.",
    });
  }

  return reports;
}
