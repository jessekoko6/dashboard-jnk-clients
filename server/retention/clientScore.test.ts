import { describe, expect, it } from "vitest";
import {
  CLIENT_SCORE_CONFIG,
  communicationScoreEnabled,
  scoreWeightTotal,
  zoomSyncEnabled,
} from "@shared/scoreConfig";
import {
  communicationScoreInput,
  comparePulseRows,
  filterPulseRows,
  pulseVisibleTo,
  scoreClient,
  selectRecentCheckins,
  UNASSIGNED_COACH_ID,
  zoomFactsForScore,
  type ScoreInput,
} from "@shared/clientScore";
import { hasConfirmedSeriousIntent, hasWorseningCorroboration } from "./rules";

const connected = {
  workouts: { connected: true, completed: 8, programmed: 8 },
  habits: { connected: false },
  checkins: { verified: true, cycles: ["completed", "completed", "completed"] as const },
  zoom: { verified: true, attended: 4, held: 4 },
  communication: { enabled: false as const },
  progress: { connected: false as const },
  community: { connected: false as const },
  consecutiveCheckinMisses: 0,
  forceRed: null,
};

function score(overrides: Partial<ScoreInput> = {}) {
  return scoreClient({ ...connected, ...overrides });
}

describe("client score config", () => {
  it("keeps the proposed weights and bands in one place", () => {
    expect(scoreWeightTotal()).toBe(100);
    expect(CLIENT_SCORE_CONFIG.weights).toEqual({
      workouts: 25,
      checkins: 20,
      habits: 15,
      zoom: 15,
      communication: 10,
      progress: 10,
      community: 5,
    });
    expect(CLIENT_SCORE_CONFIG.greenMin).toBe(75);
    expect(CLIENT_SCORE_CONFIG.yellowMin).toBe(50);
    expect(CLIENT_SCORE_CONFIG.minimumCoverageRatio).toBe(0.6);
    expect(zoomSyncEnabled({})).toBe(false);
    expect(communicationScoreEnabled({})).toBe(false);
    expect(zoomSyncEnabled({ ZOOM_SYNC_ENABLED: "true" })).toBe(true);
    expect(communicationScoreEnabled({ COMMUNICATION_SCORE_ENABLED: "false" })).toBe(false);
  });
});

describe("client score", () => {
  it("rescales over connected categories and leaves the rest out", () => {
    const result = score();
    expect(result.available).toBe(60);
    expect(result.score).toBe(100);
    expect(result.band).toBe("GREEN");
    expect(result.categories.find(category => category.id === "habits")?.state).toBe("not_connected");
    expect(result.categories.find(category => category.id === "communication")?.state).toBe("proposed_off");
    expect(result.categories.find(category => category.id === "workouts")?.earned).toBe(25);
  });

  it("stays insufficient below 60 percent coverage and does not treat gaps as zero", () => {
    const result = score({
      workouts: { connected: false },
      zoom: { verified: false },
    });
    expect(result.available).toBe(20);
    expect(result.score).toBeNull();
    expect(result.band).toBe("INSUFFICIENT DATA");
    expect(result.reason).toBe("Not enough connected data to score.");
  });

  it("scores at the 60 point boundary and withholds 59", () => {
    const atBoundary = score();
    expect(atBoundary.available).toBe(60);
    expect(atBoundary.band).not.toBe("INSUFFICIENT DATA");
    const under = scoreClient({
      ...connected,
      config: {
        ...CLIENT_SCORE_CONFIG,
        weights: { ...CLIENT_SCORE_CONFIG.weights, workouts: 24 },
      },
    });
    expect(under.available).toBe(59);
    expect(under.band).toBe("INSUFFICIENT DATA");
    expect(under.score).toBeNull();
  });

  it("maps rounded scores onto the proposed bands", () => {
    expect(score({
      workouts: { connected: true, completed: 6, programmed: 8 },
      zoom: { verified: true, attended: 3, held: 4 },
    }).score).toBe(83);
    const yellow = score({
      workouts: { connected: true, completed: 4, programmed: 8 },
      zoom: { verified: true, attended: 2, held: 4 },
    });
    expect(yellow.score).toBe(67);
    expect(yellow.band).toBe("YELLOW");
    expect(yellow.reason).toBe("4 of 8 programmed workouts logged, 2 of last 4 Zoom calls.");
    const red = score({
      workouts: { connected: true, completed: 0, programmed: 8 },
      checkins: { verified: true, cycles: ["missed", "missed", "missed"] },
      zoom: { verified: true, attended: 0, held: 4 },
      consecutiveCheckinMisses: 3,
    });
    expect(red.score).toBe(0);
    expect(red.band).toBe("RED");
    expect(red.reason).toBe("missed last 3 check-ins, 0 of 8 programmed workouts logged, 0 of last 4 Zoom calls.");
  });

  it("scores check-ins as full, half, and zero across the last three cycles", () => {
    const mixed = score({
      checkins: { verified: true, cycles: ["completed", "late", "missed"] },
    });
    const checkins = mixed.categories.find(category => category.id === "checkins");
    expect(checkins?.earned).toBeCloseTo(20 / 3 + 10 / 3, 5);
    expect(selectRecentCheckins([
      { status: "scheduled", dueAt: "2026-12-01", cadence: "weekly" },
      { status: "missed", dueAt: "2026-11-24", cadence: "weekly" },
      { status: "completed", dueAt: "2026-11-17", cadence: "biweekly" },
      { status: "late", dueAt: "2026-11-10", cadence: "weekly" },
      { status: "completed", dueAt: "2026-11-03", cadence: "weekly" },
      { status: "unknown", dueAt: "2026-10-27", cadence: "weekly" },
    ], "weekly", 3)).toEqual({ verified: true, cycles: ["missed", "late", "completed"] });
    expect(selectRecentCheckins([], "unknown", 3)).toEqual({ verified: false });
  });

  it("excludes zoom when a held call is unmatched and does not call that a miss", () => {
    expect(zoomFactsForScore({
      fresh: true,
      startDate: "2026-09-01",
      today: "2026-12-01",
      windowDays: 28,
      facts: [
        { callDate: "2026-11-18", attended: "yes" },
        { callDate: "2026-11-25", attended: "unknown" },
      ],
    })).toEqual({ verified: false });
    const result = score({ zoom: { verified: false } });
    expect(result.categories.find(category => category.id === "zoom")?.state).toBe("insufficient");
    expect(result.reason).not.toContain("Zoom");
    expect(result.band).toBe("INSUFFICIENT DATA");
  });

  it("ignores stale zoom, calls before the start date, and weeks with no held call", () => {
    expect(zoomFactsForScore({
      fresh: false,
      startDate: "2026-09-01",
      today: "2026-12-01",
      windowDays: 28,
      facts: [{ callDate: "2026-11-18", attended: "no" }],
    })).toEqual({ verified: false });
    expect(zoomFactsForScore({
      fresh: true,
      startDate: "2026-11-20",
      today: "2026-12-01",
      windowDays: 28,
      facts: [{ callDate: "2026-11-12", attended: "no" }],
    })).toEqual({ verified: false });
    expect(zoomFactsForScore({
      fresh: true,
      startDate: "2026-11-20",
      today: "2026-12-01",
      windowDays: 28,
      facts: [{ callDate: "2026-11-12", attended: "no" }, { callDate: "2026-11-25", attended: "yes" }],
    })).toEqual({ verified: true, attended: 1, held: 1 });
    expect(zoomFactsForScore({
      fresh: true,
      startDate: "2026-09-01",
      today: "2026-12-01",
      windowDays: 28,
      facts: [{ callDate: "2026-11-18", attended: "no" }, { callDate: "2026-11-25", attended: "yes" }],
    })).toEqual({ verified: true, attended: 1, held: 2 });
  });

  it("scores a week without a client message as zero and does not turn that into red by itself", () => {
    const covered = {
      enabled: true as const,
      connected: true as const,
      observable: true,
      coverageStartedAt: "2026-10-01T00:00:00.000Z",
      now: "2026-12-01T00:00:00.000Z",
    };
    const off = score({ communication: { enabled: false } });
    expect(off.categories.find(category => category.id === "communication")?.state).toBe("proposed_off");
    expect(off.available).toBe(60);
    const tooNew = score({
      communication: { ...covered, observable: false, lastMessageAt: null },
    });
    expect(tooNew.categories.find(category => category.id === "communication")?.state).toBe("insufficient");
    expect(tooNew.available).toBe(60);
    const recent = score({
      communication: { ...covered, lastMessageAt: "2026-11-28T00:00:00.000Z" },
    });
    expect(recent.categories.find(category => category.id === "communication")?.earned).toBe(10);
    const week = score({
      communication: { ...covered, lastMessageAt: "2026-11-23T00:00:00.000Z" },
    });
    expect(week.categories.find(category => category.id === "communication")?.earned).toBe(0);
    expect(week.band).toBe("GREEN");
    expect(week.reason).toBe("No client message in Trainerize for 8 days (last: 2026-11-23).");
    const none = score({
      communication: { ...covered, lastMessageAt: null },
    });
    expect(none.categories.find(category => category.id === "communication")?.earned).toBe(0);
    expect(none.reason).toContain("(last: none)");
    expect(none.band).not.toBe("RED");
  });

  it("leaves communication insufficient when the receiver, match, or first week is missing", () => {
    const now = "2026-12-01T00:00:00.000Z";
    const base = {
      sourceFresh: true,
      matched: true,
      clientStartedAt: "2026-10-01T00:00:00.000Z",
      webhookLiveAt: "2026-10-01T00:00:00.000Z",
      lastMessageAt: null as string | null,
      now,
    };
    expect(communicationScoreInput({ ...base, sourceFresh: false }).connected).toBe(false);
    expect(communicationScoreInput({ ...base, matched: false }).connected).toBe(false);
    expect(communicationScoreInput({ ...base, clientStartedAt: "2026-11-28T00:00:00.000Z" }).observable).toBe(false);
    expect(communicationScoreInput({ ...base, webhookLiveAt: "2026-11-28T00:00:00.000Z" }).observable).toBe(false);
    expect(communicationScoreInput(base).observable).toBe(true);
    const unmatched = score({ communication: communicationScoreInput({ ...base, matched: false }) });
    expect(unmatched.categories.find(category => category.id === "communication")?.state).toBe("insufficient");
    expect(unmatched.band).not.toBe("RED");
  });

  it("forces red for a confirmed serious concern or worsening record even with a high score", () => {
    const serious = score({ forceRed: "serious" });
    expect(serious.score).toBe(100);
    expect(serious.band).toBe("RED");
    expect(serious.reason).toContain("coach-confirmed serious concern");
    const thin = score({
      workouts: { connected: false },
      zoom: { verified: false },
      forceRed: "worsening",
    });
    expect(thin.band).toBe("RED");
    expect(hasConfirmedSeriousIntent("I need to cancel", [])).toBe(true);
    expect(hasWorseningCorroboration([
      { type: "worsening_unresolved_concern", confirmed: true, at: new Date("2026-11-01T00:00:00.000Z") },
      { type: "worsening_unresolved_concern", confirmed: true, at: new Date("2026-11-03T00:00:00.000Z") },
    ])).toBe(true);
    expect(hasWorseningCorroboration([
      { type: "worsening_unresolved_concern", confirmed: true, at: new Date("2026-11-01T00:00:00.000Z") },
      { type: "worsening_unresolved_concern", confirmed: true, at: new Date("2026-11-01T12:00:00.000Z") },
    ])).toBe(false);
  });

  it("caps two consecutive misses at yellow and refuses red from one miss or zoom alone", () => {
    const capped = score({
      checkins: { verified: true, cycles: ["missed", "missed", "completed"] },
      consecutiveCheckinMisses: 2,
    });
    expect(capped.score).toBe(78);
    expect(capped.band).toBe("YELLOW");
    expect(capped.reason).toBe("missed last 2 check-ins.");

    const oneMiss = scoreClient({
      ...connected,
      workouts: { connected: true, completed: 4, programmed: 4 },
      checkins: { verified: true, cycles: ["missed", "completed", "completed"] },
      zoom: { verified: false },
      consecutiveCheckinMisses: 1,
      config: {
        ...CLIENT_SCORE_CONFIG,
        greenMin: 90,
        yellowMin: 80,
        weights: { workouts: 10, checkins: 90, habits: 0, zoom: 0, communication: 0, progress: 0, community: 0 },
      },
    });
    expect(oneMiss.score).toBe(70);
    expect(oneMiss.band).toBe("YELLOW");
    expect(oneMiss.reason).toBe("missed last check-in.");

    const zoomAlone = scoreClient({
      ...connected,
      zoom: { verified: true, attended: 0, held: 4 },
      config: {
        ...CLIENT_SCORE_CONFIG,
        weights: { ...CLIENT_SCORE_CONFIG.weights, zoom: 70, workouts: 30, checkins: 0, habits: 0, communication: 0, progress: 0, community: 0 },
      },
      checkins: { verified: false },
    });
    expect(zoomAlone.score).toBe(30);
    expect(zoomAlone.band).toBe("YELLOW");
    expect(zoomAlone.reason).toBe("0 of last 4 Zoom calls.");
  });

  it("still allows red when a single miss is not the only shortfall", () => {
    const result = score({
      workouts: { connected: true, completed: 0, programmed: 8 },
      checkins: { verified: true, cycles: ["missed", "completed", "completed"] },
      zoom: { verified: true, attended: 0, held: 4 },
      consecutiveCheckinMisses: 1,
    });
    expect(result.band).toBe("RED");
    expect(result.reason).toBe("missed last check-in, 0 of 8 programmed workouts logged, 0 of last 4 Zoom calls.");
  });
});

describe("pulse order and scope", () => {
  const rows = [
    { clientName: "Sam", band: "GREEN" as const, score: 90, coachId: "ava" },
    { clientName: "Noor", band: "INSUFFICIENT DATA" as const, score: null, coachId: UNASSIGNED_COACH_ID },
    { clientName: "Jules", band: "YELLOW" as const, score: 67, coachId: "priya" },
    { clientName: "Casey", band: "YELLOW" as const, score: 78, coachId: "ben" },
    { clientName: "Rowan", band: "RED" as const, score: 10, coachId: "ava" },
    { clientName: "Alex", band: "RED" as const, score: 0, coachId: "ava" },
  ];

  it("sorts worst first and does not treat insufficient data as zero", () => {
    expect([...rows].sort(comparePulseRows).map(row => row.clientName)).toEqual([
      "Alex",
      "Rowan",
      "Jules",
      "Casey",
      "Sam",
      "Noor",
    ]);
  });

  it("shows a coach only their clients and keeps unassigned for the head coach", () => {
    expect(filterPulseRows(rows, { role: "coach", coachId: "ava" }).map(row => row.clientName).sort()).toEqual(["Alex", "Rowan", "Sam"]);
    expect(pulseVisibleTo({ role: "coach", coachId: "ava" }, { coachId: UNASSIGNED_COACH_ID })).toBe(false);
    expect(filterPulseRows(rows, { role: "coach", coachId: null }).some(row => row.coachId === UNASSIGNED_COACH_ID)).toBe(false);
    expect(filterPulseRows(rows, { role: "head_coach", coachId: null })).toHaveLength(rows.length);
    expect(rows.find(row => row.coachId === UNASSIGNED_COACH_ID)?.clientName).toBe("Noor");
  });

});
