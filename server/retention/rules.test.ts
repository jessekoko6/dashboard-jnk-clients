import { describe, expect, it } from "vitest";
import { assessRetentionRisk, followUpDueAt, reconcileCycleOutcome } from "./rules";

const day = (value: string) => new Date(`${value}T05:00:00.000Z`);

describe("retention risk rules", () => {
  it("does not make one scheduled miss high risk", () => {
    const result = assessRetentionRisk({
      cycles: [{ dueAt: day("2026-10-29"), status: "missed" }],
      evidence: [],
    });
    expect(result.riskLevel).toBe("GREEN");
    expect(result.escalationRequired).toBe(false);
    expect(result.consecutiveMisses).toBe(1);
  });

  it("makes two consecutive scheduled misses a provisional yellow signal", () => {
    const result = assessRetentionRisk({
      cycles: [
        { dueAt: day("2026-10-29"), status: "missed" },
        { dueAt: day("2026-10-22"), status: "missed" },
      ],
      evidence: [],
    });
    expect(result.riskLevel).toBe("YELLOW");
    expect(result.pattern).toBe("repeated");
    expect(result.followUpDays).toBe(3);
  });

  it("requires confirmed serious concern for red and does not clear it after a late completion", () => {
    const result = assessRetentionRisk({
      cycles: [{ dueAt: day("2026-10-29"), status: "late" }],
      evidence: [{ type: "cancellation_intent", confirmed: true, at: day("2026-10-28") }],
      confirmedIntent: "Client said they intend to cancel.",
      positiveEngagement: true,
    });
    expect(result.riskLevel).toBe("RED");
    expect(result.escalationRequired).toBe(true);
  });

  it("does not escalate a single worsening concern without independently dated corroboration", () => {
    const result = assessRetentionRisk({
      cycles: [{ dueAt: day("2026-10-29"), status: "completed" }],
      evidence: [{ type: "worsening_unresolved_concern", confirmed: true, at: day("2026-10-28") }],
    });
    expect(result.riskLevel).not.toBe("RED");
  });

  it("keeps absent schedule/source data insufficient rather than treating it as a miss", () => {
    const result = assessRetentionRisk({ cycles: [], evidence: [] });
    expect(result.riskLevel).toBe("INSUFFICIENT DATA");
    expect(result.consecutiveMisses).toBe(0);
  });
});

describe("cycle reconciliation", () => {
  it("records a completion after a miss as late and repeats as a duplicate", () => {
    expect(reconcileCycleOutcome("missed", "checkin_completed")).toEqual({ kind: "apply", status: "late" });
    expect(reconcileCycleOutcome("late", "checkin_completed")).toEqual({ kind: "duplicate", status: "late" });
  });

  it("does not let a later missed event overwrite a completed cycle", () => {
    expect(reconcileCycleOutcome("completed", "checkin_missed")).toMatchObject({ kind: "conflict" });
  });

  it("schedules subsequent recommendations only from documented outreach", () => {
    expect(followUpDueAt("follow_up", day("2026-10-20"), null)).toBeNull();
    expect(followUpDueAt("follow_up", day("2026-10-20"), day("2026-10-21"))?.toISOString()).toBe("2026-10-24T05:00:00.000Z");
  });
});
