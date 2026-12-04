import { describe, expect, it, vi, afterEach } from "vitest";
import { cronRequestAuthorized, schedulerJobs, schedulerStatus, withMysqlLock } from "./scheduler";

afterEach(() => { vi.unstubAllEnvs(); });

describe("scheduler jobs", () => {
  it("keeps the zoom attendance job on the timer", () => {
    expect(schedulerJobs().map(job => job.name)).toEqual([
      "ghl-roster",
      "checkins",
      "retention",
      "trainerize",
      "trainerize-messages",
      "zoom",
    ]);
    expect(schedulerJobs().find(job => job.name === "zoom")?.everyMs).toBe(6 * 60 * 60 * 1000);
    expect(schedulerJobs().find(job => job.name === "checkins")?.everyMs).toBe(15 * 60 * 1000);
  });

  it("logs only a status word", () => {
    expect(schedulerStatus({ status: "error", message: "secret token" })).toBe("error");
    expect(schedulerStatus({ status: "healthy" })).toBe("healthy");
    expect(schedulerStatus({ status: "disabled" })).toBe("disabled");
    expect(schedulerStatus({ heldCalls: 4 })).toBe("finished");
  });
});

describe("scheduler authorization and lock", () => {
  it("accepts only the shared cron secret", () => {
    vi.stubEnv("CRON_SECRET", "cron-secret");
    const req = (value?: string, authorization?: string) => ({
      header(name: string) {
        if (name === "x-cron-secret") return value;
        if (name === "authorization") return authorization;
        return undefined;
      },
    });
    expect(cronRequestAuthorized(req("cron-secret") as never)).toBe(true);
    expect(cronRequestAuthorized(req(undefined, "Bearer cron-secret") as never)).toBe(true);
    expect(cronRequestAuthorized(req("nope") as never)).toBe(false);
  });

  it("does not run overlapping work", async () => {
    if (!process.env.DATABASE_URL) return;
    let release: () => void = () => {};
    const holding = withMysqlLock("unit", () => new Promise<void>(resolve => { release = resolve; }));
    await new Promise(resolve => setTimeout(resolve, 50));
    const skipped = await withMysqlLock("unit", async () => "ran");
    expect(skipped).toEqual({ skipped: true });
    release();
    await expect(holding).resolves.toMatchObject({ skipped: false });
  });
});
