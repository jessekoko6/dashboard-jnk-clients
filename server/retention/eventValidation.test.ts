import { describe, expect, it } from "vitest";
import { eventChronologyIssue, interchangeableSurveyFamily, surveyFamilyIssue } from "./eventValidation";

const now = new Date("2026-10-29T12:00:00.000Z");
const base = { eventType: "checkin_completed" as const, occurredAt: "2026-10-28T16:00:00.000Z", openedAt: "2026-10-28T10:00:00.000Z", dueAt: "2026-10-29T05:00:00.000Z", submittedAt: "2026-10-28T15:59:00.000Z" };

describe("source chronology", () => {
  it("allows a real completion before the deadline and a delayed delivery", () => {
    expect(eventChronologyIssue(base, null, now)).toBeNull();
  });
  it("rejects a missed outcome before the due time", () => {
    expect(eventChronologyIssue({ ...base, eventType: "checkin_missed" }, null, now)).toMatch(/before its deadline/);
  });
  it("rejects an occurrence or submission in the future", () => {
    expect(eventChronologyIssue({ ...base, occurredAt: "2026-10-30T16:00:00.000Z" }, null, now)).toMatch(/future/);
    expect(eventChronologyIssue({ ...base, submittedAt: "2026-10-30T16:00:00.000Z" }, null, now)).toMatch(/later/);
  });
  it("rejects pre-opening submissions but accepts small source clock skew", () => {
    expect(eventChronologyIssue({ ...base, submittedAt: "2026-10-27T16:00:00.000Z" }, null, now)).toMatch(/precedes/);
    expect(eventChronologyIssue({ ...base, submittedAt: "2026-10-28T09:59:00.000Z" }, null, now)).toBeNull();
  });
  it("checks a cycle-ID-only miss against the resolved recorded deadline", () => {
    expect(eventChronologyIssue({ eventType: "checkin_missed", occurredAt: now.toISOString() }, { openedAt: new Date("2026-10-29T10:00:00.000Z"), dueAt: new Date("2026-10-30T05:00:00.000Z") }, now)).toMatch(/before its deadline/);
  });
  it("rejects conflicting deadlines and future missed-to-late transitions", () => {
    const cycle = { openedAt: new Date(base.openedAt), dueAt: new Date(base.dueAt), status: "scheduled" };
    expect(eventChronologyIssue({ ...base, dueAt: "2026-11-05T05:00:00.000Z" }, cycle, now)).toMatch(/conflicts/);
    expect(eventChronologyIssue({ ...base, dueAt: null }, { ...cycle, dueAt: new Date("2026-10-30T05:00:00.000Z"), status: "missed" }, now)).toMatch(/future cycle/);
  });
  it("accepts a legitimate missed outcome observed after its deadline", () => {
    expect(eventChronologyIssue({ eventType: "checkin_missed", occurredAt: now.toISOString(), dueAt: base.dueAt, openedAt: base.openedAt }, null, now)).toBeNull();
  });
});

describe("approved survey families", () => {
  it("allows both weekly versions without deriving a cadence from the form", () => {
    expect(surveyFamilyIssue("weekly", "6ZP86gKH2fzZ1K1ijBHM")).toBeNull();
    expect(surveyFamilyIssue("weekly", "LCAGRctakc2OvaUUhXm1")).toBeNull();
    expect(interchangeableSurveyFamily("weekly", "6ZP86gKH2fzZ1K1ijBHM", "LCAGRctakc2OvaUUhXm1")).toBe(true);
  });
  it("rejects cross-cadence results and unverified monthly results", () => {
    expect(surveyFamilyIssue("biweekly", "6ZP86gKH2fzZ1K1ijBHM")).toMatch(/biweekly/);
    expect(surveyFamilyIssue("weekly", "sbZ92lskISzzgIpTNBAs")).toMatch(/weekly/);
    expect(surveyFamilyIssue("monthly", "LCAGRctakc2OvaUUhXm1")).toMatch(/verified/);
  });
});
