import { describe, expect, it } from "vitest";
import type { RetentionCase } from "@shared/retention";
import {
  buildRetentionReport,
  type ReportingCase,
  type ReportingFacts,
} from "./reporting";

const at = (value: string) => `${value}T10:00:00.000Z`;

function caseFact(
  id: string,
  overrides: Partial<ReportingCase> = {}
): ReportingCase {
  const base: RetentionCase = {
    id,
    clientId: `client-${id}`,
    clientName: `Client ${id}`,
    coachId: "coach-a",
    coachName: "Coach A",
    riskLevel: "YELLOW",
    status: "Outreach required",
    reason: "Recorded review fixture",
    recommendedAction: "Review recorded facts.",
    barrier: "Unknown",
    confidence: "Medium",
    pattern: "repeated",
    flaggedAt: at("2026-01-10"),
    updatedAt: at("2026-01-10"),
    followUpDue: null,
    startDate: "2026-01-01T00:00:00.000Z",
    endDate: null,
    cadence: "weekly",
    consecutiveMisses: 2,
    escalationRequired: false,
    confirmedIntent: null,
    suggestedMessage: null,
    assessmentSource: "rules",
    evidence: [],
  };
  return { ...base, ...overrides };
}

function metric(facts: ReportingFacts, label: string) {
  const result = buildRetentionReport(facts).find(item => item.label === label);
  if (!result) throw new Error(`Missing metric: ${label}`);
  return result;
}

describe("retention reporting", () => {
  it("uses only valid flagged at-risk cases and explicit post-outreach re-engagement outcomes", () => {
    const facts: ReportingFacts = {
      cases: [
        caseFact("measured"),
        caseFact("response-only"),
        caseFact("outcome-before-outreach"),
        caseFact("baseline-green", { riskLevel: "GREEN" }),
        caseFact("insufficient", { riskLevel: "INSUFFICIENT DATA" }),
      ],
      interventions: [
        { caseId: "measured", kind: "outreach", at: at("2026-01-11") },
        { caseId: "response-only", kind: "outreach", at: at("2026-01-11") },
        { caseId: "outcome-before-outreach", kind: "outreach", at: at("2026-01-12") },
        { caseId: "baseline-green", kind: "outreach", at: at("2026-01-11") },
      ],
      outcomes: [
        { caseId: "measured", kind: "response", confirmed: true, occurredAt: at("2026-01-12") },
        { caseId: "measured", kind: "reengaged", confirmed: true, occurredAt: at("2026-01-13") },
        { caseId: "response-only", kind: "response", confirmed: true, occurredAt: at("2026-01-13") },
        { caseId: "outcome-before-outreach", kind: "reengaged", confirmed: true, occurredAt: at("2026-01-11") },
        { caseId: "baseline-green", kind: "reengaged", confirmed: true, occurredAt: at("2026-01-13") },
      ],
    };

    expect(metric(facts, "Flagged at-risk alert workload")).toMatchObject({
      value: 3,
      denominator: 5,
    });
    expect(metric(facts, "At-risk re-engagement after documented outreach")).toMatchObject({
      value: 100,
      denominator: 1,
      unit: "%",
    });
    expect(metric(facts, "At-risk re-engagement after documented outreach").explanation).toContain(
      "response alone is not counted"
    );
  });

  it("requires a separately recorded post-outreach renewal or cancellation disposition", () => {
    const facts: ReportingFacts = {
      cases: [caseFact("renewed"), caseFact("cancelled"), caseFact("same-time")],
      interventions: [
        { caseId: "renewed", kind: "outreach", at: at("2026-02-01") },
        { caseId: "cancelled", kind: "outreach", at: at("2026-02-01") },
        { caseId: "same-time", kind: "outreach", at: at("2026-02-01") },
      ],
      outcomes: [
        { caseId: "renewed", kind: "renewed", confirmed: true, occurredAt: at("2026-02-02") },
        { caseId: "cancelled", kind: "cancelled", confirmed: true, occurredAt: at("2026-02-02") },
        { caseId: "same-time", kind: "renewed", confirmed: true, occurredAt: at("2026-02-01") },
      ],
    };

    expect(metric(facts, "At-risk renewals after documented outreach")).toMatchObject({
      value: 50,
      denominator: 2,
    });
    expect(metric(facts, "At-risk cancellations after documented outreach")).toMatchObject({
      value: 50,
      denominator: 2,
    });
  });

  it("uses unique human-reviewed cases, never outcome-row count, for false positives", () => {
    const facts: ReportingFacts = {
      cases: [
        caseFact("false-positive", { assessmentSource: "coach-confirmed" }),
        caseFact("reviewed-by-outcome"),
      ],
      outcomes: [
        { caseId: "false-positive", kind: "false_positive", confirmed: true, occurredAt: at("2026-03-01") },
        { caseId: "false-positive", kind: "false_positive", confirmed: true, occurredAt: at("2026-03-02") },
        { caseId: "reviewed-by-outcome", kind: "resolved", confirmed: true, occurredAt: at("2026-03-02") },
      ],
    };

    expect(metric(facts, "Human-confirmed false positives")).toMatchObject({
      value: 50,
      denominator: 2,
      unit: "%",
    });
  });

  it("reports confirmed barriers and documented 30/60/90-day cancellation timing without inventing a population rate", () => {
    const facts: ReportingFacts = {
      cases: [
        caseFact("early", {
          assessmentSource: "coach-confirmed",
          barrier: "Scheduling conflict",
          startDate: "2026-01-01T00:00:00.000Z",
        }),
        caseFact("later", {
          assessmentSource: "coach-confirmed",
          barrier: "Unknown / insufficient evidence",
          startDate: "2026-01-01T00:00:00.000Z",
        }),
        caseFact("missing-start", { startDate: null }),
      ],
      outcomes: [
        { caseId: "early", kind: "cancelled", confirmed: true, occurredAt: "2026-01-20T00:00:00.000Z" },
        { caseId: "later", kind: "cancelled", confirmed: true, occurredAt: "2026-03-12T00:00:00.000Z" },
        { caseId: "missing-start", kind: "cancelled", confirmed: true, occurredAt: "2026-01-20T00:00:00.000Z" },
      ],
    };

    expect(metric(facts, "Confirmed barrier frequency: Scheduling conflict")).toMatchObject({
      value: 1,
      denominator: 1,
    });
    expect(metric(facts, "Documented cancellations within first 30 days")).toMatchObject({
      value: 50,
      denominator: 2,
      unit: "%",
    });
    expect(metric(facts, "Documented cancellations within first 60 days")).toMatchObject({
      value: 50,
      denominator: 2,
    });
    expect(metric(facts, "Documented cancellations within first 90 days")).toMatchObject({
      value: 100,
      denominator: 2,
    });
  });

  it("returns explanatory unavailable rows rather than fabricated empty-data outcomes or patterns", () => {
    const facts: ReportingFacts = { cases: [caseFact("no-history")] };

    for (const label of [
      "At-risk re-engagement after documented outreach",
      "At-risk renewals after documented outreach",
      "At-risk cancellations after documented outreach",
      "Confirmed barrier frequencies",
      "Documented cancellations within first 30 days",
      "Coach outcome pattern",
      "Tenure outcome pattern",
      "Seasonal outcome pattern",
      "Human-confirmed false positives",
      "Recorded intervention workload",
      "Open follow-up workload",
    ]) {
      expect(metric(facts, label).value).toBeNull();
      expect(metric(facts, label).explanation).toMatch(/Unavailable|unavailable/);
    }
  });
});
