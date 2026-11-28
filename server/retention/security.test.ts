import { describe, expect, it } from "vitest";
import { canAccessCoachId } from "./access";
import { equalDigest, sha256 } from "./security";
import {
  branchMissedEventFromRoster,
  ghlBranchMissedSchema,
  hasRegisteredScheduledIdentity,
  validateGhlPayload,
  type GhlBranchRosterClient,
} from "./routes";

describe("live scope authorization", () => {
  it("permits a coach only on their mapped coach ID and permits a Head Coach across assignments", () => {
    expect(canAccessCoachId({ role: "coach", coachId: "coach-a" }, "coach-a")).toBe(true);
    expect(canAccessCoachId({ role: "coach", coachId: "coach-a" }, "coach-b")).toBe(false);
    expect(canAccessCoachId({ role: "head_coach", coachId: null }, "coach-b")).toBe(true);
  });
});

describe("webhook and scheduler authentication helpers", () => {
  it("compares stored webhook digests without accepting a wrong value", () => {
    const expected = sha256("fictional-token");
    expect(equalDigest(sha256("fictional-token"), expected)).toBe(true);
    expect(equalDigest(sha256("wrong-token"), expected)).toBe(false);
  });

  it("requires a registered matching platform scheduler identity", () => {
    const task = { taskUid: "task-1", active: true, kind: "retention_reassessment" };
    expect(hasRegisteredScheduledIdentity({ isCron: true, taskUid: "task-1" }, task)).toBe(true);
    expect(hasRegisteredScheduledIdentity({ isCron: true, taskUid: "task-2" }, task)).toBe(false);
    expect(hasRegisteredScheduledIdentity({ isCron: false, taskUid: "task-1" }, task)).toBe(false);
  });
});

describe("GHL field contract", () => {
  const base = {
    source: "ghl" as const,
    eventType: "checkin_completed" as const,
    locationId: "sTATGdVMRKSG0iclq2nb" as const,
    contactId: "fictional-contact",
    coachId: "coach-a",
    cadence: "weekly" as const,
    eligibility: "active" as const,
    surveyId: "6ZP86gKH2fzZ1K1ijBHM",
    cycleId: "fictional-cycle",
    submittedAt: "2026-10-29T05:01:00.000Z",
    occurredAt: "2026-10-29T05:01:00.000Z",
  };

  it("accepts either approved weekly version on a verified weekly cycle", () => {
    expect(() => validateGhlPayload(base)).not.toThrow();
    expect(() => validateGhlPayload({ ...base, surveyId: "LCAGRctakc2OvaUUhXm1" })).not.toThrow();
  });

  it("rejects an approved survey attached to the wrong verified cadence", () => {
    expect(() => validateGhlPayload({ ...base, cadence: "biweekly" })).toThrow(/biweekly/);
  });

  it("rejects a result that has neither a reliable cycle ID nor verified due timestamp", () => {
    expect(() => validateGhlPayload({ ...base, cycleId: undefined, submittedAt: "2026-10-29T05:01:00.000Z" })).toThrow(/cycleId or actual dueAt/);
  });

  it("allows a surveyless workflow-outcome miss but keeps other misses strict", () => {
    const missed = {
      ...base,
      eventType: "checkin_missed" as const,
      surveyId: undefined,
      submittedAt: undefined,
      openedAt: "2026-10-29T01:00:00.000Z",
      dueAt: "2026-10-29T05:00:00.000Z",
      occurredAt: "2026-10-29T05:01:00.000Z",
    };

    expect(() => validateGhlPayload(missed)).toThrow(/approved mapped survey ID/);
    expect(() =>
      validateGhlPayload({ ...missed, observation: "workflow_outcome" })
    ).not.toThrow();
  });
});

describe("GHL shared reminder branch normalization", () => {
  const branchPayload = ghlBranchMissedSchema.parse({
    eventId: "synthetic-reminder-event",
    contactId: "synthetic-contact",
    // This shared branch metadata is intentionally stale/static.
    cadence: "weekly",
    surveyId: "6ZP86gKH2fzZ1K1ijBHM",
    cycleId: "synthetic-cycle",
    openedAt: "2026-10-29T01:00:00.000Z",
    dueAt: "2026-10-29T05:00:00.000Z",
    occurredAt: "2026-10-29T05:01:00.000Z",
  });
  const activeRosterClient = {
    displayName: "Synthetic Client",
    email: "synthetic@example.test",
    coachId: "synthetic-coach",
    cadence: "weekly",
    eligibility: "active",
  } satisfies GhlBranchRosterClient;

  it.each(["biweekly", "monthly"] as const)(
    "uses the current %s roster cadence instead of static weekly branch metadata",
    cadence => {
      const event = branchMissedEventFromRoster(branchPayload, {
        ...activeRosterClient,
        cadence,
      });

      expect(event).toMatchObject({
        cadence,
        surveyId: null,
        observation: "workflow_outcome",
      });
      expect(() => validateGhlPayload(event)).not.toThrow();
    }
  );

  it("rejects a roster client with unknown cadence or inactive eligibility", () => {
    expect(() =>
      branchMissedEventFromRoster(branchPayload, {
        ...activeRosterClient,
        cadence: "unknown",
      })
    ).toThrow(/verified current roster cadence/);
    expect(() =>
      branchMissedEventFromRoster(branchPayload, {
        ...activeRosterClient,
        eligibility: "paused",
      })
    ).toThrow(/active current roster client/);
  });
});
