import { describe, expect, it } from "vitest";
import {
  ZOOM_GROUP_CALLS,
  anchoredDates,
  heldCallFromStart,
  isAnchoredDate,
  missesForUnheldDates,
} from "./zoomSchedule";

const support = ZOOM_GROUP_CALLS.find(series => series.meetingId === "84934891254")!;
const training = ZOOM_GROUP_CALLS.find(series => series.meetingId === "83553279771")!;
const afternoon = ZOOM_GROUP_CALLS.find(series => series.meetingId === "89641808881")!;
const evening = ZOOM_GROUP_CALLS.find(series => series.meetingId === "88248129017")!;

describe("zoom anchored schedule", () => {
  it("keeps the four allowlisted meetings and no others", () => {
    expect(ZOOM_GROUP_CALLS.map(series => series.meetingId)).toEqual([
      "83553279771",
      "84934891254",
      "89641808881",
      "88248129017",
    ]);
  });

  it("holds support on the Nov 14 phase and skips the week between", () => {
    expect(isAnchoredDate(support, "2026-11-14")).toBe(true);
    expect(isAnchoredDate(support, "2026-11-21")).toBe(false);
    expect(isAnchoredDate(support, "2026-11-28")).toBe(true);
    expect(isAnchoredDate(support, "2026-10-31")).toBe(true);
    expect(anchoredDates(support, "2026-11-01", "2026-11-30")).toEqual(["2026-11-14", "2026-11-28"]);
  });

  it("counts each nutrition slot on its own Tuesday phase", () => {
    expect(isAnchoredDate(afternoon, "2026-11-17")).toBe(true);
    expect(isAnchoredDate(evening, "2026-11-17")).toBe(true);
    expect(isAnchoredDate(afternoon, "2026-11-24")).toBe(false);
    expect(isAnchoredDate(evening, "2026-12-01")).toBe(true);
    expect(afternoon.hour).toBe(13);
    expect(evening.hour).toBe(19);
  });

  it("holds weekly training every Wednesday near 18:00 Eastern", () => {
    expect(isAnchoredDate(training, "2026-11-11")).toBe(true);
    expect(isAnchoredDate(training, "2026-11-18")).toBe(true);
    expect(isAnchoredDate(training, "2026-11-12")).toBe(false);
    expect(heldCallFromStart(training, "2026-11-18T23:00:00.000Z")).toEqual({ callDate: "2026-11-18" });
    expect(heldCallFromStart(support, "2026-11-14T14:00:00.000Z")).toEqual({ callDate: "2026-11-14" });
    expect(heldCallFromStart(support, "2026-11-21T14:00:00.000Z")).toBeNull();
    expect(heldCallFromStart(afternoon, "2026-11-17T18:00:00.000Z")).toEqual({ callDate: "2026-11-17" });
    expect(heldCallFromStart(evening, "2026-11-18T00:00:00.000Z")).toEqual({ callDate: "2026-11-17" });
  });

  it("does not turn a skipped anchored date into a miss", () => {
    const anchored = anchoredDates(support, "2026-11-01", "2026-11-30");
    const held = ["2026-11-14"];
    const unheld = anchored.filter(date => !held.includes(date));
    expect(unheld).toEqual(["2026-11-28"]);
    expect(missesForUnheldDates(unheld)).toEqual([]);
  });
});
