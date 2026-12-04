import { describe, expect, it, vi } from "vitest";
import { probeTrainerizeData, summarizeTrainerizeProbe } from "./trainerizeProbe";

const env = { TRAINERIZE_API_TOKEN: "trainerize-token-value", TRAINERIZE_GROUP_ID: "287131" };
const range = { start: "2026-11-17", end: "2026-12-01" };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("Trainerize data probe", () => {
  it("reports names, counts, and the date range without values, notes, photos, or the token", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).endsWith("/user/getClientList")) {
        return jsonResponse({
          users: [{
            id: 42,
            email: "ada@example.com",
            status: "active",
            trainingPhase: "Build block",
            notes: "private coaching note",
            program: { title: "secret program title" },
          }],
        });
      }
      if (String(url).endsWith("/habits/getList")) {
        return jsonResponse({
          total: 1,
          habits: [{
            id: 3,
            type: "customHabit",
            name: "water-secret",
            totalItems: 18,
            totalCompleted: 9,
            startDate: "2026-11-01",
            endDate: "2026-12-31",
            habitsDetail: { nutritionPortion: { protein: 2, note: "secret portion note" } },
          }],
        });
      }
      if (String(url).endsWith("/trainingPlan/getList")) {
        return jsonResponse({
          plans: [{
            id: 9,
            name: "secret program title",
            instruction: "private coaching note",
            startDate: "2026-11-01",
            endDate: "2026-12-31",
            duration: 8,
            durationType: "week",
          }],
        });
      }
      return jsonResponse({
        calendar: [
          {
            date: "2026-11-20",
            items: [
              { type: "nutrition", status: "tracked", mealName: "pizza dinner", notes: "secret meal note", photo: "https://photos.example/meal.jpg" },
              { type: "habit", status: "tracked", habitName: "water-secret" },
              { type: "workoutRegular", status: "tracked", comment: "felt tired" },
            ],
          },
          {
            date: "2026-11-21",
            items: [{ type: "meal", status: "scheduled", compliance: true, message: "do not return this text" }],
          },
        ],
      });
    });
    const report = await probeTrainerizeData("ada@example.com", {
      env,
      fetchImpl: fetchImpl as typeof fetch,
      now: new Date("2026-12-01T12:00:00.000Z"),
      findClient: async () => ({ email: "ada@example.com", trainerizeId: "42" }),
      emailIsActive: async () => true,
    });
    expect(report.nutrition).toMatchObject({
      result: "ok",
      httpStatus: 200,
      recordCount: 2,
      dayCount: 2,
      dateRange: range,
    });
    expect(report.nutrition.fieldNames).toEqual(["compliance", "mealName", "status", "type"]);
    expect(report.habits).toMatchObject({ result: "ok", httpStatus: 200, recordCount: 1, dayCount: null, dateRange: null });
    expect(report.habits.fieldNames).toEqual(["endDate", "startDate", "totalCompleted", "totalItems"]);
    expect(report.workouts).toMatchObject({ result: "ok", httpStatus: 200, recordCount: 1, dayCount: 1, dateRange: range });
    expect(report.workouts.fieldNames).toEqual(["status", "type"]);
    expect(report.programPhase).toMatchObject({
      result: "ok",
      httpStatus: 200,
      fieldNames: ["duration", "durationType", "endDate", "id", "name", "startDate"],
      recordCount: 1,
      dateRange: null,
    });
    const packed = JSON.stringify(report);
    for (const secret of ["trainerize-token-value", "pizza dinner", "secret meal note", "water-secret", "felt tired", "Build block", "secret program title", "do not return this text", "photos.example", "ada@example.com"]) {
      expect(packed).not.toContain(secret);
    }
    const urls = fetchImpl.mock.calls.map(call => String(call[0]));
    expect(urls).toEqual([
      "https://api.trainerize.com/v03/user/getClientList",
      "https://api.trainerize.com/v03/calendar/getList",
      "https://api.trainerize.com/v03/trainingPlan/getList",
      "https://api.trainerize.com/v03/habits/getList",
    ]);
  });

  it("says not available when the confirmed reads have no nutrition, habit, or phase fields", () => {
    const report = summarizeTrainerizeProbe({
      rosterStatus: 200,
      user: { id: 7, email: "ada@example.com", status: "active" },
      calendarStatus: 200,
      calendar: { calendar: [{ date: "2026-11-20", items: [{ type: "workoutRegular", status: "tracked" }] }] },
      dateRange: range,
    });
    expect(report.workouts.result).toBe("ok");
    expect(report.nutrition.result).toBe("not available");
    expect(report.habits.result).toBe("not available");
    expect(report.programPhase.result).toBe("not available");
    expect(report.nutrition.httpStatus).toBe(200);
    expect(report.nutrition.recordCount).toBeNull();
  });

  it("reports the HTTP status when a read fails and does not keep the body", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).endsWith("/user/getClientList")) {
        return jsonResponse({ users: [{ id: 42, email: "ada@example.com", trainingPhase: "Build" }] });
      }
      return jsonResponse({ error: "hidden failure body", note: "nope" }, 403);
    });
    const report = await probeTrainerizeData("42", {
      env,
      fetchImpl: fetchImpl as typeof fetch,
      findClient: async () => ({ email: "ada@example.com", trainerizeId: "42" }),
      emailIsActive: async () => true,
    });
    expect(report.workouts).toMatchObject({ result: "failed", httpStatus: 403, fieldNames: [], recordCount: null });
    expect(report.nutrition).toMatchObject({ result: "failed", httpStatus: 403, fieldNames: [], recordCount: null });
    expect(report.habits.result).toBe("failed");
    expect(report.programPhase.result).toBe("failed");
    expect(JSON.stringify(report)).not.toContain("hidden failure body");
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("does not call Trainerize when the client is not an active roster match", async () => {
    const fetchImpl = vi.fn();
    const report = await probeTrainerizeData("missing@example.com", {
      env,
      fetchImpl: fetchImpl as typeof fetch,
      findClient: async () => null,
    });
    expect(report.workouts.result).toBe("not available");
    expect(report.nutrition.result).toBe("not available");
    expect(report.habits.result).toBe("not available");
    expect(report.programPhase.result).toBe("not available");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
