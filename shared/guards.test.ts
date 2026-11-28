import { describe, expect, it } from "vitest";
import { cronAuthorized, runWithLock, trainerizeWebhookAuthorized, webhookAuthorized } from "./guards";

describe("request guards", () => {
  it("accepts the shared webhook secret and rejects a missing one", () => {
    expect(webhookAuthorized({ "x-jnk-webhook-secret": "sekret" }, "sekret")).toBe(true);
    expect(webhookAuthorized({ authorization: "Bearer sekret" }, "sekret")).toBe(true);
    expect(webhookAuthorized({ "x-jnk-webhook-secret": "nope" }, "sekret")).toBe(false);
    expect(webhookAuthorized({ "x-jnk-webhook-secret": "sekret" }, undefined)).toBe(false);
  });

  it("reads the Trainerize header and the cron header", () => {
    expect(trainerizeWebhookAuthorized({ "tr-secretkey": "tz" }, { trainerize: "tz", fallback: "other" })).toBe(true);
    expect(trainerizeWebhookAuthorized({ "tr-secretkey": "other" }, { fallback: "other" })).toBe(true);
    expect(cronAuthorized({ "x-cron-secret": "cron" }, "cron")).toBe(true);
    expect(cronAuthorized({}, "cron")).toBe(false);
  });
});

describe("scheduler lock", () => {
  it("skips work when the lock is already held", async () => {
    let held = false;
    const calls: string[] = [];
    const lock = {
      async tryLock() {
        if (held) return false;
        held = true;
        return true;
      },
      async unlock() {
        held = false;
      },
    };
    const first = runWithLock(lock, async () => {
      calls.push("start");
      const second = await runWithLock(lock, async () => {
        calls.push("overlap");
      });
      expect(second.skipped).toBe(true);
      calls.push("finish");
    });
    await expect(first).resolves.toEqual({ skipped: false });
    expect(calls).toEqual(["start", "finish"]);
    expect(held).toBe(false);
  });

  it("releases the lock when the job throws", async () => {
    let held = false;
    const lock = {
      async tryLock() {
        held = true;
        return true;
      },
      async unlock() {
        held = false;
      },
    };
    await expect(
      runWithLock(lock, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(held).toBe(false);
  });
});
