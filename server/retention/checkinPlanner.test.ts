import { describe, expect, it } from "vitest";
import { buildExpectedCycles } from "./checkinPlanner";

const base = {
  contactId: "contact-123",
  eligibility: "active" as const,
  // GHL exposes this verified IANA alias; the planner must use the caller's
  // account configuration rather than the sandbox/default time zone.
  timeZone: "US/Central",
  monitoringStartedAt: new Date("2026-01-01T12:00:00.000Z"),
  startDate: "2026-01-01",
};

function localDates(result: ReturnType<typeof buildExpectedCycles>) {
  return result.cycles.map(cycle => cycle.localWednesday);
}

describe("expected check-in calendar planning", () => {
  it("uses the next Wednesday after a weekly start on another weekday", () => {
    const result = buildExpectedCycles({ ...base, cadence: "weekly", firstCheckinDate: "2026-10-26", now: new Date("2026-10-29T16:00:00Z") });
    expect(result.issue).toBeUndefined();
    expect(localDates(result)).toEqual(["2026-10-28"]);
    expect(result.cycles[0]?.openedAt).toBe("2026-10-28T10:00:00.000Z");
  });

  it("uses the Wednesday 05:00 to Thursday 00:00 account-local window (19 hours, not 24)", () => {
    const result = buildExpectedCycles({
      ...base,
      cadence: "weekly",
      now: new Date("2026-10-29T16:00:00.000Z"),
    });
    const cycle = result.cycles.at(-1)!;

    expect(cycle.localWednesday).toBe("2026-10-28");
    expect(cycle.openedAt).toBe("2026-10-28T10:00:00.000Z");
    expect(cycle.dueAt).toBe("2026-10-29T05:00:00.000Z");
    expect(
      new Date(cycle.dueAt).getTime() - new Date(cycle.openedAt).getTime()
    ).toBe(19 * 60 * 60 * 1000);
    expect(cycle.cycleId).toBe("contact-123:2026-10-28");
    expect(cycle.expectedSurveyIds).toEqual([
      "6ZP86gKH2fzZ1K1ijBHM",
      "LCAGRctakc2OvaUUhXm1",
    ]);
  });

  it("keeps the same local calendar window through spring and fall DST changes", () => {
    const spring = buildExpectedCycles({
      ...base,
      cadence: "weekly",
      now: new Date("2026-03-13T12:00:00.000Z"),
    }).cycles.find(cycle => cycle.localWednesday === "2026-03-11")!;
    const fall = buildExpectedCycles({
      ...base,
      cadence: "weekly",
      now: new Date("2026-11-06T12:00:00.000Z"),
    }).cycles.find(cycle => cycle.localWednesday === "2026-11-04")!;

    expect(spring.openedAt).toBe("2026-03-11T10:00:00.000Z");
    expect(spring.dueAt).toBe("2026-03-12T05:00:00.000Z");
    expect(fall.openedAt).toBe("2026-11-04T11:00:00.000Z");
    expect(fall.dueAt).toBe("2026-11-05T06:00:00.000Z");
    for (const cycle of [spring, fall]) {
      expect(
        new Date(cycle.dueAt).getTime() - new Date(cycle.openedAt).getTime()
      ).toBe(19 * 60 * 60 * 1000);
    }
  });

  it("uses calendar-week arithmetic for a reliable biweekly Wednesday phase and leaves off-weeks closed", () => {
    const result = buildExpectedCycles({
      ...base,
      cadence: "biweekly",
      firstCheckinDate: "2026-10-07",
      now: new Date("2026-11-19T12:00:00.000Z"),
    });

    expect(localDates(result)).toEqual([
      "2026-10-21",
      "2026-11-04",
      "2026-11-18",
    ]);
    expect(localDates(result)).not.toContain("2026-10-28");
    expect(
      result.cycles.every(
        cycle => cycle.expectedSurveyIds[0] === "sbZ92lskISzzgIpTNBAs"
      )
    ).toBe(true);
  });

  it("does not create historical cycles before the actual monitoring baseline", () => {
    const result = buildExpectedCycles({
      ...base,
      cadence: "weekly",
      monitoringStartedAt: new Date("2026-10-14T16:00:00.000Z"),
      now: new Date("2026-10-29T16:00:00.000Z"),
    });

    // The October 14 window opened before the 12:00 local baseline, so only
    // subsequently opened cycles are eligible for reconciliation.
    expect(localDates(result)).toEqual(["2026-10-21", "2026-10-28"]);
  });

  it("does not open weekly cycles before a known future first-check-in date", () => {
    const result = buildExpectedCycles({
      ...base,
      cadence: "weekly",
      firstCheckinDate: "2026-11-04",
      now: new Date("2026-10-29T16:00:00.000Z"),
    });

    expect(result).toEqual({ cycles: [] });
  });

  it("fails safe for unverified monthly mapping and an invalid biweekly phase", () => {
    expect(
      buildExpectedCycles({
        ...base,
        cadence: "monthly",
        now: new Date("2026-10-29T16:00:00.000Z"),
      })
    ).toEqual({ cycles: [], issue: "monthly_calendar_mapping_unverified" });
    expect(
      buildExpectedCycles({
        ...base,
        cadence: "biweekly",
        firstCheckinDate: "2026-10-08",
        now: new Date("2026-10-29T16:00:00.000Z"),
      })
    ).toEqual({ cycles: [], issue: "first_checkin_date_not_wednesday" });
  });
});
