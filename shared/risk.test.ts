import { describe, expect, it } from "vitest";
import { assessRisk } from "./risk";

describe("retention risk", () => {
  it("flags a missed check-in and a quiet first month", () => {
    expect(
      assessRisk({ missedCheckIn: true, daysSinceActivity: 1, inFirst30Days: true, daysUntilProgramEnd: 80 }).level,
    ).toBe("at_risk");
    expect(
      assessRisk({ missedCheckIn: false, daysSinceActivity: 4, inFirst30Days: true, daysUntilProgramEnd: 80 }).level,
    ).toBe("at_risk");
  });

  it("watches a quiet later month and stays clear when nothing is wrong", () => {
    expect(
      assessRisk({ missedCheckIn: false, daysSinceActivity: 8, inFirst30Days: false, daysUntilProgramEnd: 40 }).level,
    ).toBe("watch");
    expect(
      assessRisk({ missedCheckIn: false, daysSinceActivity: 1, inFirst30Days: false, daysUntilProgramEnd: 40 }).level,
    ).toBe("clear");
  });
});
