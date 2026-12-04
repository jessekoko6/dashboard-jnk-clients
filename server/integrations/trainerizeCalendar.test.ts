import { describe, expect, it } from "vitest";
import { scoreClient } from "@shared/clientScore";
import {
  activityRatio,
  combineHabitPages,
  matchRosterByEmail,
  readHabitsPage,
  selectCurrentTrainingPlan,
  summarizeCalendar,
} from "./trainerizeCalendar";

const today = "2026-12-04";

describe("Trainerize calendar counts", () => {
  it("counts tracked and past scheduled workouts and drops notes, photos, and body stats", () => {
    const counts = summarizeCalendar({
      calendar: [
        {
          date: "2026-12-01",
          items: [
            { type: "workoutRegular", status: "tracked", title: "Lower body", comment: "private note" },
            { type: "bodyStat", status: "tracked", weight: 180 },
            { type: "reminderPhoto", status: "tracked" },
          ],
        },
        {
          date: "2026-12-02",
          items: [{ type: "workout", status: "scheduled" }],
        },
        {
          date: "2026-12-06",
          items: [{ type: "workout", status: "scheduled" }],
        },
      ],
    }, today);
    expect(counts).toMatchObject({
      trackedWorkouts: 1,
      pastScheduledWorkouts: 1,
      habitsSeen: false,
      nutritionSeen: false,
    });
    expect(JSON.stringify(counts)).not.toContain("private note");
    expect(JSON.stringify(counts)).not.toContain("Lower body");
  });

  it("counts habit and nutrition items only when those types are present", () => {
    const counts = summarizeCalendar({
      calendar: [
        {
          date: "2026-12-01",
          items: [
            { type: "habit", status: "tracked", name: "water goal" },
            { type: "nutrition", status: "tracked", mealName: "dinner plate", photo: "https://photos.example/x.jpg" },
            { type: "nutrition", status: "tracked" },
          ],
        },
        { date: "2026-12-02", items: [{ type: "meal", status: "scheduled" }] },
      ],
    }, today);
    expect(counts?.habitsSeen).toBe(true);
    expect(counts?.habitsTracked).toBe(1);
    expect(counts?.nutritionSeen).toBe(true);
    expect(counts?.nutritionLoggedDays).toBe(1);
    expect(JSON.stringify(counts)).not.toContain("water goal");
    expect(JSON.stringify(counts)).not.toContain("dinner plate");
    expect(JSON.stringify(counts)).not.toContain("photos.example");
  });

  it("leaves habits unseen when the documented calendar types have no habit item", () => {
    const counts = summarizeCalendar({
      calendar: [{ date: "2026-12-01", items: [
        { type: "workout", status: "tracked" },
        { type: "cardio", status: "tracked" },
        { type: "bodyStat", status: "scheduled" },
        { type: "dailyMessage", status: "scheduled" },
      ] }],
    }, today);
    expect(counts?.habitsSeen).toBe(false);
    expect(counts?.nutritionSeen).toBe(false);
    expect(activityRatio({ fresh: true, seen: false, completed: 0, programmed: 0 })).toEqual({ connected: false });
  });
});

describe("current habit totals", () => {
  it("sums totalItems and totalCompleted and drops names and portion text", () => {
    const page = readHabitsPage({
      total: 1,
      habits: [{
        name: "water-secret",
        type: "customHabit",
        totalItems: 18,
        totalCompleted: 9,
        startDate: "2026-11-01",
        endDate: "2026-12-31",
        habitsDetail: { nutritionPortion: { protein: 2 } },
      }],
    });
    const totals = combineHabitPages(page ? [page] : [], false);
    expect(totals).toEqual({
      seen: true,
      completed: 9,
      programmed: 18,
      windowStart: "2026-11-01",
      windowEnd: "2026-12-31",
    });
    expect(JSON.stringify(totals)).not.toContain("water-secret");
    const scored = scoreClient({
      workouts: { connected: false },
      habits: activityRatio({ fresh: true, seen: true, completed: totals.completed, programmed: totals.programmed }),
      checkins: { verified: true, cycles: ["completed", "completed", "completed"] },
      zoom: { verified: false },
      communication: { enabled: false },
      progress: { connected: false },
      community: { connected: false },
      consecutiveCheckinMisses: 0,
      forceRed: null,
    });
    expect(scored.categories.find(category => category.id === "habits")?.state).toBe("scored");
    expect(scored.categories.find(category => category.id === "habits")?.detail).toContain("current habit assignment");
  });

  it("treats an empty current list and a broken total as insufficient, not red", () => {
    const empty = combineHabitPages([readHabitsPage({ total: 0, habits: [] })!], false);
    expect(empty).toMatchObject({ seen: true, completed: 0, programmed: 0 });
    expect(readHabitsPage({ habits: [{ totalItems: 2, totalCompleted: 5, name: "too many" }] })).toBeNull();
    const none = scoreClient({
      workouts: { connected: false },
      habits: activityRatio({ fresh: true, seen: true, completed: 0, programmed: 0 }),
      checkins: { verified: false },
      zoom: { verified: false },
      communication: { enabled: false },
      progress: { connected: false },
      community: { connected: false },
      consecutiveCheckinMisses: 0,
      forceRed: null,
    });
    expect(none.categories.find(category => category.id === "habits")?.state).toBe("insufficient");
    expect(none.band).toBe("INSUFFICIENT DATA");
  });
});

describe("training plan selection", () => {
  it("keeps one current plan's name and dates and drops instructions", () => {
    const plan = selectCurrentTrainingPlan({
      plans: [{
        id: 1,
        name: "Strength block",
        instruction: "coach only note",
        startDate: "2026-11-01",
        endDate: "2026-12-31",
        duration: 8,
        durationType: "week",
      }],
    }, today);
    expect(plan).toEqual({
      programName: "Strength block",
      programStart: "2026-11-01",
      programEnd: "2026-12-31",
      ambiguous: false,
    });
  });

  it("stores nothing when two plans both cover today", () => {
    const plan = selectCurrentTrainingPlan({
      plans: [
        { name: "A", startDate: "2026-11-01", endDate: "2026-12-31" },
        { name: "B", startDate: "2026-12-01", endDate: "2027-01-15" },
      ],
    }, today);
    expect(plan).toEqual({ programName: null, programStart: null, programEnd: null, ambiguous: true });
  });
});

describe("roster email matching", () => {
  const clients = [
    { id: "c1", email: "Ada@Example.com" },
    { id: "c2", email: "sam@example.com" },
    { id: "c3", email: "sam@example.com" },
  ];

  it("matches one exact email and skips missing or duplicate emails", () => {
    const result = matchRosterByEmail({
      users: [
        { id: 10, email: "ada@example.com" },
        { id: 11, email: "sam@example.com" },
        { id: 12 },
        { id: 14, email: "only@example.com" },
      ],
    }, [...clients, { id: "c4", email: "only@example.com" }]);
    expect(result.matches.map(match => match.trainerizeId).sort()).toEqual(["10", "14"]);
    expect(result.withoutEmail).toBe(1);
    expect(result.ambiguousEmails).toBe(1);
  });

  it("does not turn a missing workout count into a red score", () => {
    const scored = scoreClient({
      workouts: activityRatio({ fresh: true, seen: true, completed: 0, programmed: 0 }),
      habits: { connected: false },
      checkins: { verified: false },
      zoom: { verified: false },
      communication: { enabled: false },
      progress: { connected: false },
      community: { connected: false },
      consecutiveCheckinMisses: 0,
      forceRed: null,
    });
    expect(scored.categories.find(category => category.id === "workouts")?.state).toBe("insufficient");
    expect(scored.band).toBe("INSUFFICIENT DATA");
  });
});
