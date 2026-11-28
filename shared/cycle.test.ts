import { describe, expect, it } from "vitest";
import { latestOpenedCycle, missedCheckInEvent, zapMissedCycle } from "./cycle";

const ZONE = "America/Chicago";

describe("check-in cycle", () => {
  it("matches the live zap after Thursday midnight Central", () => {
    const event = missedCheckInEvent("contact-1", "2026-11-28T00:00:00.000Z", ZONE);
    expect(event).toMatchObject({
      eventId: "ghl-missed:contact-1:2026-11-25",
      cycleId: "contact-1:2026-11-25",
      cycleDate: "2026-11-25",
      openedAt: "2026-11-25T11:00:00.000Z",
      dueAt: "2026-11-26T06:00:00.000Z",
    });
  });

  it("rejects a missed event that arrives before the deadline", () => {
    expect(zapMissedCycle("2026-11-26T02:00:00.000Z", ZONE)).toBeNull();
  });

  it("keeps the window open on Wednesday afternoon and closed the next Saturday", () => {
    const open = latestOpenedCycle(new Date("2026-11-25T20:00:00.000Z"), ZONE);
    expect(open.phase).toBe("open");
    expect(open.cycleDate).toBe("2026-11-25");

    const closed = latestOpenedCycle(new Date("2026-11-28T18:00:00.000Z"), ZONE);
    expect(closed.phase).toBe("past_due");
    expect(closed.cycleDate).toBe("2026-11-25");
  });

  it("does not open Wednesday's cycle before 5:00 Central", () => {
    const early = latestOpenedCycle(new Date("2026-11-25T10:30:00.000Z"), ZONE);
    expect(early.cycleDate).toBe("2026-11-18");
    expect(early.phase).toBe("past_due");
  });
});
