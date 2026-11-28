import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrainerizeMessageWorkerResult } from "@shared/trainerizeMessages";
import {
  TRAINERIZE_MESSAGE_LIMITS, verifyTrainerizeMessageDetail, decodeTrainerizeMessageText,
  runTrainerizeMessageWorker, trainerizeMessageReceiptIsDue, trainerizeMessageRetryAt,
  readTrainerizeMessageDetail, readTrainerizeMessageThreadList,
  type TrainerizeMessageWorkerDependencies, type TrainerizeMessageWorkerStore,
  type TrainerizeMessageClaim, type TrainerizeMessageMetadata,
} from "./trainerizeMessages";

type Receipt = Parameters<TrainerizeMessageWorkerStore["claim"]>[0];
const now = new Date("2026-11-01T17:00:00.000Z");
const expected: TrainerizeMessageMetadata = { groupId: "fixture-group", messageId: "200", threadId: "300", senderId: "400", recipientId: "100" };
function detail(overrides: Record<string, unknown> = {}) {
  return { messageID: 200, type: "text", source: "user", sender: { id: 400, type: "client", firstName: "MUST NOT STORE" },
    body: "Client &amp; exact &lt;text&gt; &#x1f44b;", sentTime: "2026-11-01 16:59:30", ...overrides };
}
function threadList(overrides: Record<string, unknown> = {}) {
  return { total: 1, threads: [{ threadID: 300, threadType: "mainThread", ccUsers: [{ userID: 400, name: "MUST NOT STORE" }], excerpt: "MUST NOT STORE", ...overrides }] };
}
function receipt(overrides: Partial<Receipt> = {}): Receipt {
  return { id: "11111111-1111-4111-8111-111111111111", ...expected, keyId: "fixture-key", receivedAt: now,
    status: "queued", attemptCount: 0, nextAttemptAt: now, leaseToken: null, leaseExpiresAt: null, processedAt: null, ...overrides };
}
function memoryFixture(input: Receipt[] = [receipt()]) {
  const rows = new Map(input.map(row => [row.id, { ...row }]));
  const retained: unknown[] = [];
  let keyActive = true;
  let client: { id: string; eligibility: string; sourceSnapshot: unknown } | null = { id: "internal-client", eligibility: "active", sourceSnapshot: { rosterPresent: true } };
  const leaseOwned = (row: TrainerizeMessageClaim, at: Date) => {
    const current = rows.get(row.id)!;
    return current.status === "processing" && current.leaseToken === row.leaseToken && current.leaseExpiresAt!.getTime() > at.getTime();
  };
  const store: TrainerizeMessageWorkerStore = {
    hasActiveKey: vi.fn(async () => keyActive),
    // Deliberately ignores limit: worker itself must enforce the hard item cap.
    due: vi.fn(async at => [...rows.values()].filter(row => trainerizeMessageReceiptIsDue(row, at))),
    claim: vi.fn(async (row, at, token) => {
      const current = rows.get(row.id)!;
      if (!keyActive || current.attemptCount !== row.attemptCount || !trainerizeMessageReceiptIsDue(current, at)) return null;
      const claim = { ...current, status: "processing" as const, attemptCount: current.attemptCount + 1,
        leaseToken: token, leaseExpiresAt: new Date(at.getTime() + TRAINERIZE_MESSAGE_LIMITS.leaseMs) };
      rows.set(row.id, claim); return claim;
    }),
    keyActive: vi.fn(async () => keyActive),
    resolveClient: vi.fn(async () => client),
    finish: vi.fn(async (row, status, at, content) => {
      if (!leaseOwned(row, at)) return false;
      rows.set(row.id, { ...rows.get(row.id)!, status: keyActive ? status : "ignored", processedAt: at, leaseToken: null, leaseExpiresAt: null });
      if (keyActive && status === "processed" && content) retained.push(content);
      return keyActive;
    }),
    retry: vi.fn(async (row, at) => {
      if (!leaseOwned(row, at)) return false;
      rows.set(row.id, { ...rows.get(row.id)!, status: row.attemptCount >= 4 ? "failed" : "retry",
        nextAttemptAt: trainerizeMessageRetryAt(row.attemptCount, at), leaseToken: null, leaseExpiresAt: null });
      return true;
    }),
  };
  let leases = 0;
  const deps: TrainerizeMessageWorkerDependencies = {
    configured: () => true, store, read: vi.fn(async () => detail()), readThreads: vi.fn(async () => threadList()),
    verify: verifyTrainerizeMessageDetail, now: () => now, leaseId: () => `fixture-lease-${leases++}`,
  };
  return { rows, retained, deps, store, revoke: () => { keyActive = false; }, setClient: (value: typeof client) => { client = value; } };
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("official Trainerize message and thread response contract", () => {
  it("accepts only independently matched direct client text in the documented response shape", () => {
    const decision = verifyTrainerizeMessageDetail(detail(), expected, threadList());
    expect(decision).toEqual({ status: "processed", message: { text: "Client & exact <text> 👋", messageAt: new Date("2026-11-01T16:59:30.000Z") } });
    expect(JSON.stringify(decision)).not.toContain("MUST NOT STORE");
  });
  it("normalizes only the documented single extra thread array nesting level", () => {
    const nested = { total: 1, threads: [threadList().threads] };
    expect(verifyTrainerizeMessageDetail(detail(), expected, nested).status).toBe("processed");
    expect(verifyTrainerizeMessageDetail(detail(), expected, { threads: [[nested.threads]] }).status).toBe("needs_review");
  });
  it("never assumes mainThread is direct and never trusts webhook body as detail", () => {
    expect(verifyTrainerizeMessageDetail(detail(), expected).status).toBe("needs_review");
    expect(verifyTrainerizeMessageDetail(detail(), expected, threadList({ ccUsers: undefined })).status).toBe("needs_review");
    expect(verifyTrainerizeMessageDetail(detail(), expected, threadList({ ccUsers: [{ userID: 400 }, { userID: 500 }] })).status).toBe("ignored");
    expect(verifyTrainerizeMessageDetail(detail(), expected, threadList({ ccUsers: [] })).status).toBe("needs_review");
    expect(verifyTrainerizeMessageDetail({ ...detail(), fromUser: { userID: 400 }, sender: undefined }, expected, threadList()).status).toBe("needs_review");
  });
  it.each([
    { messageID: 201 }, { messageID: "200" }, { sender: { id: 401, type: "client" } },
    { sender: { id: "400", type: "client" } }, { sender: { id: 400 } }, { threadID: 301 },
    { groupID: "other" }, { body: "" }, { body: null }, { body: "x".repeat(33_000) },
    { type: "unknown" }, { source: undefined },
  ])("quarantines unsupported identity/schema/body without text: %j", override => {
    const result = verifyTrainerizeMessageDetail(detail(override), expected, threadList());
    expect(result).toEqual({ status: "needs_review" });
  });
  it.each([
    { sender: { id: 400, type: "trainer" } }, { type: "file" }, { type: "appear" }, { source: "activity" },
    { attachment: { id: 10 } },
  ])("excludes coach/system/non-text/attachment: %j", override => {
    expect(verifyTrainerizeMessageDetail(detail(override), expected, threadList())).toEqual({ status: "ignored" });
  });
  it("requires the exact thread and its single matching counterpart, not names or excerpts", () => {
    for (const threads of [threadList({ threadID: 301 }), threadList({ threadID: "300" }), threadList({ ccUsers: [{ userID: 401 }] }),
      threadList({ ccUsers: [{ userID: "400" }] }), threadList({ groupID: "other" }),
      { threads: [...threadList().threads, ...threadList().threads] },
    ]) expect(verifyTrainerizeMessageDetail(detail(), expected, threads).status).toBe("needs_review");
    expect(verifyTrainerizeMessageDetail(detail(), { ...expected, recipientId: expected.senderId }, threadList()).status).toBe("needs_review");
    expect(verifyTrainerizeMessageDetail(detail(), expected, threadList({ threadType: "otherThread" })).status).toBe("processed");
  });
  it("keeps verified text with an explicitly null timestamp for unknown or invalid provider time", () => {
    for (const sentTime of [null, "not-time", "2026-02-30 12:00:00", "2026-11-01T16:59:30Z"]) {
      expect(verifyTrainerizeMessageDetail(detail({ sentTime }), expected, threadList())).toMatchObject({ status: "processed", message: { messageAt: null } });
    }
  });
  it("decodes once without executing markup, stripping literal words or following links", () => {
    expect(decodeTrainerizeMessageText("&lt;script&gt;literal&lt;/script&gt; &amp;lt; &#60; &#x3e;")).toBe("<script>literal</script> &lt; < >");
    expect(decodeTrainerizeMessageText("<literal client words>")).toBe("<literal client words>");
    expect(decodeTrainerizeMessageText("&#x110000; &#xD800;")).toBe("&#x110000; &#xD800;");
  });
});

describe("bounded queue worker with revocation, retries and leases", () => {
  it("stays awaiting_setup until both credentials and a dedicated active key exist", async () => {
    const fixture = memoryFixture(); fixture.revoke();
    expect((await runTrainerizeMessageWorker(fixture.deps)).status).toBe("awaiting_setup");
    expect(fixture.deps.read).not.toHaveBeenCalled(); expect(fixture.store.due).not.toHaveBeenCalled();
    fixture.deps.configured = () => false;
    expect((await runTrainerizeMessageWorker(fixture.deps)).status).toBe("awaiting_setup");
  });
  it("performs at most five messages/ten reads with concurrency two even if store returns extra rows", async () => {
    const fixture = memoryFixture(Array.from({ length: 20 }, (_, index) => receipt({ id: `fixture-${index}`, messageId: String(200 + index) })));
    let inFlight = 0; let max = 0;
    fixture.deps.read = vi.fn(async id => { inFlight++; max = Math.max(max, inFlight); await new Promise(resolve => setTimeout(resolve, 3)); inFlight--; return detail({ messageID: id }); });
    const result = await runTrainerizeMessageWorker(fixture.deps);
    expect(result).toMatchObject({ attempted: 10, processed: 5, failed: 0 });
    expect(fixture.deps.read).toHaveBeenCalledTimes(5); expect(fixture.deps.readThreads).toHaveBeenCalledTimes(5); expect(max).toBe(2);
    expect(fixture.retained).toHaveLength(5); expect(JSON.stringify(fixture.retained)).not.toContain("MUST NOT STORE");
  });
  it("only reads the exact event message ID and recipient; unmatched/inactive clients cause no API read", async () => {
    const fixture = memoryFixture();
    const result = await runTrainerizeMessageWorker(fixture.deps);
    expect(result.processed).toBe(1); expect(fixture.deps.read).toHaveBeenCalledWith(200); expect(fixture.deps.readThreads).toHaveBeenCalledWith(100);
    for (const client of [null, { id: "internal-client", eligibility: "paused", sourceSnapshot: {} }, { id: "internal-client", eligibility: "active", sourceSnapshot: { rosterPresent: false } }]) {
      const excluded = memoryFixture(); excluded.setClient(client); await runTrainerizeMessageWorker(excluded.deps);
      expect(excluded.deps.read).not.toHaveBeenCalled(); expect(excluded.retained).toHaveLength(0);
    }
  });
  it("revocation after claim prevents detail reads; revocation after first read prevents thread read and text", async () => {
    const fixture = memoryFixture();
    fixture.store.keyActive = vi.fn(async () => { fixture.revoke(); return false; });
    await runTrainerizeMessageWorker(fixture.deps); expect(fixture.deps.read).not.toHaveBeenCalled(); expect(fixture.retained).toHaveLength(0);
    const during = memoryFixture();
    during.deps.read = vi.fn(async () => { during.revoke(); return detail(); });
    await runTrainerizeMessageWorker(during.deps); expect(during.deps.readThreads).not.toHaveBeenCalled(); expect(during.retained).toHaveLength(0);
  });
  it("revocation/eligibility change while fetching never persists body", async () => {
    const fixture = memoryFixture();
    fixture.deps.readThreads = vi.fn(async () => { fixture.revoke(); return threadList(); });
    await runTrainerizeMessageWorker(fixture.deps); expect(fixture.retained).toHaveLength(0);
    const changed = memoryFixture();
    changed.deps.readThreads = vi.fn(async () => { changed.setClient(null); return threadList(); });
    await runTrainerizeMessageWorker(changed.deps); expect(changed.retained).toHaveLength(0);
  });
  it("quarantines unknown schema/group/directness without persisting any fetched body", async () => {
    const fixture = memoryFixture(); fixture.deps.readThreads = vi.fn(async () => threadList({ ccUsers: [{ userID: 400 }, { userID: 401 }] }));
    const result = await runTrainerizeMessageWorker(fixture.deps); expect(result.ignored).toBe(1); expect(fixture.retained).toHaveLength(0);
    const unknown = memoryFixture(); unknown.deps.read = vi.fn(async () => ({ message: detail() }));
    expect((await runTrainerizeMessageWorker(unknown.deps)).review).toBe(1); expect(unknown.retained).toHaveLength(0);
  });
  it("retries transient failures with bounded four attempts/backoff and generic aggregate output", async () => {
    const fixture = memoryFixture(); fixture.deps.read = vi.fn(async () => { throw new Error("MUST NOT LOG BODY CREDENTIAL"); });
    let at = now;
    fixture.deps.now = () => at;
    for (let attempt = 1; attempt <= 4; attempt++) {
      const result = await runTrainerizeMessageWorker(fixture.deps);
      expect(result).toMatchObject({ status: "error", attempted: 1, failed: 1 });
      expect(JSON.stringify(result)).not.toContain("MUST NOT LOG");
      const row = [...fixture.rows.values()][0]; expect(row.attemptCount).toBe(attempt); expect(row.status).toBe(attempt === 4 ? "failed" : "retry");
      at = row.nextAttemptAt;
    }
    await runTrainerizeMessageWorker(fixture.deps); expect(fixture.deps.read).toHaveBeenCalledTimes(4);
    expect(trainerizeMessageRetryAt(1, now).getTime() - now.getTime()).toBe(60_000);
    expect(trainerizeMessageRetryAt(3, now).getTime() - now.getTime()).toBe(900_000);
  });
  it("does not steal fresh leases, reclaims expired leases, and refuses final-attempt reclaim", async () => {
    const fresh = receipt({ status: "processing", attemptCount: 1, leaseToken: "other", leaseExpiresAt: new Date(now.getTime() + 1) });
    expect(trainerizeMessageReceiptIsDue(fresh, now)).toBe(false);
    expect(trainerizeMessageReceiptIsDue({ ...fresh, leaseExpiresAt: now }, now)).toBe(true);
    expect(trainerizeMessageReceiptIsDue({ ...fresh, attemptCount: 4, leaseExpiresAt: now }, now)).toBe(false);
    const fixture = memoryFixture([fresh]); await runTrainerizeMessageWorker(fixture.deps); expect(fixture.deps.read).not.toHaveBeenCalled();
    const expired = memoryFixture([{ ...fresh, leaseExpiresAt: now }]); await runTrainerizeMessageWorker(expired.deps); expect(expired.deps.read).toHaveBeenCalledOnce();
  });
  it("parallel workers do not fetch a fresh lease twice", async () => {
    const fixture = memoryFixture();
    const results = await Promise.all([runTrainerizeMessageWorker(fixture.deps), runTrainerizeMessageWorker(fixture.deps)]);
    expect(results.reduce((sum: number, result: TrainerizeMessageWorkerResult) => sum + result.processed, 0)).toBe(1);
    expect(fixture.deps.read).toHaveBeenCalledOnce(); expect(fixture.retained).toHaveLength(1);
  });
});

describe("documented read-only transport (mocked fetch only)", () => {
  it("requests only exact message/get ID and bounded recipient getThreads with protected Basic auth", async () => {
    vi.stubEnv("TRAINERIZE_GROUP_ID", "fixture-group"); vi.stubEnv("TRAINERIZE_API_TOKEN", "fixture-api-secret");
    const fetchMock = vi.fn<typeof fetch>(async (_input, _init) => new Response(JSON.stringify({ fixture: true }), { status: 200 })); vi.stubGlobal("fetch", fetchMock);
    await readTrainerizeMessageDetail(200); await readTrainerizeMessageThreadList(100);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.trainerize.com/v03/message/get");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ messageID: 200 });
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.trainerize.com/v03/message/getThreads");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ userID: 100, view: "inbox", start: 0, count: 50 });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "error", method: "POST", headers: { authorization: `Basic ${Buffer.from("fixture-group:fixture-api-secret").toString("base64")}` } });
  });
  it("aborts a provider read after eight seconds and returns no credential/body detail", async () => {
    vi.useFakeTimers(); vi.stubEnv("TRAINERIZE_GROUP_ID", "fixture-group"); vi.stubEnv("TRAINERIZE_API_TOKEN", "fixture-api-secret");
    vi.stubGlobal("fetch", vi.fn((_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("MUST NOT LOG BODY CREDENTIAL"))))));
    const pending = expect(readTrainerizeMessageDetail(200)).rejects.toThrow("Message detail unavailable.");
    await vi.advanceTimersByTimeAsync(8_000); await pending;
  });
  it("rejects oversized provider response and malformed JSON without exposing raw response", async () => {
    vi.stubEnv("TRAINERIZE_GROUP_ID", "fixture-group"); vi.stubEnv("TRAINERIZE_API_TOKEN", "fixture-api-secret");
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("SECRET BODY".repeat(20_000), { status: 200 })).mockResolvedValueOnce(new Response("SECRET invalid JSON", { status: 200 })); vi.stubGlobal("fetch", fetchMock);
    await expect(readTrainerizeMessageDetail(200)).rejects.toThrow("Message detail unavailable.");
    await expect(readTrainerizeMessageDetail(200)).rejects.toThrow("Message detail unavailable.");
  });
});
