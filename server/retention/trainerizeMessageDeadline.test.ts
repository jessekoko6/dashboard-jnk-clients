import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request } from "express";
import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";

const forbidden = vi.hoisted(() => ({ getDb: vi.fn(), provider: vi.fn() }));
vi.mock("../db", () => ({ getDb: forbidden.getDb }));
vi.mock("./service", () => ({ setSourceHealth: vi.fn() }));
import {
  handleTrainerizeMessageReceipt, registerTrainerizeMessageRoutes,
  TRAINERIZE_MESSAGE_RECEIVER_PATH, type TrainerizeMessageMetadata,
  type TrainerizeMessageReceiptDependencies,
} from "./trainerizeMessages";

const auth = { keyId: "deadline-fixture-key", groupId: "deadline-fixture-group" };
const token = `trm_${"d".repeat(43)}`;
const now = new Date("2026-11-01T17:00:00.000Z");
const payload = { eventType: "msg.received", data: {
  userID: 100, messageID: 200, threadID: 300,
  fromUser: { userID: 400, name: "PRIVATE INPUT NAME" }, body: "PRIVATE INPUT TEXT",
} };
const metadata = { groupId: auth.groupId, messageId: "200", threadId: "300", senderId: "400", recipientId: "100" };
const failure = { status: 503, body: { ok: false } };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function dependencies(overrides: Partial<TrainerizeMessageReceiptDependencies> = {}): TrainerizeMessageReceiptDependencies {
  return { authenticate: vi.fn(async () => auth), enqueue: vi.fn(async () => true), now: () => now, ...overrides };
}
function receive(deps: TrainerizeMessageReceiptDependencies, body = () => payload) {
  return handleTrainerizeMessageReceipt({ header: token, body }, deps);
}
function fakeClock() { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] }); }

beforeEach(() => {
  forbidden.getDb.mockReset().mockImplementation(() => { throw new Error("Unexpected real database access"); });
  forbidden.provider.mockReset().mockRejectedValue(new Error("Unexpected provider access"));
  vi.stubGlobal("fetch", forbidden.provider);
});
afterEach(() => {
  expect(forbidden.getDb).not.toHaveBeenCalled();
  expect(forbidden.provider).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Trainerize receipt total 450 ms application-handler deadline", () => {
  it("returns fast 200 only after minimal metadata is durable, then clears its watchdog", async () => {
    fakeClock();
    const commit = deferred<boolean>();
    const enqueue = vi.fn(() => commit.promise);
    const result = receive(dependencies({ enqueue }));
    let answered = false;
    void result.then(() => { answered = true; });
    await vi.advanceTimersByTimeAsync(25);
    expect(answered).toBe(false);
    expect(enqueue).toHaveBeenCalledWith(auth, metadata, now);
    expect(JSON.stringify(enqueue.mock.calls)).not.toContain("PRIVATE INPUT");
    commit.resolve(true);
    expect(await result).toEqual({ status: 200, body: { ok: true } });
    expect(performance.now()).toBe(25);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("returns generic 503 at 450 ms for slow auth and never reads a late authenticated body", async () => {
    fakeClock();
    const authentication = deferred<typeof auth>();
    const deps = dependencies({ authenticate: vi.fn(() => authentication.promise) });
    const body = vi.fn(() => payload);
    const result = receive(deps, body);
    let answered = false;
    void result.then(() => { answered = true; });
    await vi.advanceTimersByTimeAsync(449);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual(failure);
    expect(performance.now()).toBe(450);
    authentication.resolve(auth);
    await vi.advanceTimersByTimeAsync(0);
    expect(body).not.toHaveBeenCalled();
    expect(deps.enqueue).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns 503 at 450 ms for a slow commit; a late durable commit and retry still deduplicate", async () => {
    fakeClock();
    const commit = deferred<void>();
    const stored = new Map<string, { metadata: TrainerizeMessageMetadata; at: Date }>();
    const enqueue = vi.fn(async (_auth, value: TrainerizeMessageMetadata, at: Date) => {
      await commit.promise;
      const key = `${value.groupId}/${value.messageId}`;
      if (!stored.has(key)) stored.set(key, { metadata: { ...value }, at });
      return true;
    });
    const deps = dependencies({ enqueue });
    const result = receive(deps);
    await vi.advanceTimersByTimeAsync(450);
    expect(await result).toEqual(failure);
    expect(stored.size).toBe(0);
    commit.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.size).toBe(1);
    expect(await receive({ ...deps, now: () => new Date(now.getTime() + 60_000) })).toEqual({ status: 200, body: { ok: true } });
    expect(stored.size).toBe(1);
    expect([...stored.values()]).toEqual([{ metadata, at: now }]);
    expect(JSON.stringify([...stored.values()])).not.toContain("PRIVATE INPUT");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shares one deadline across authentication and asynchronous body parsing", async () => {
    fakeClock();
    const parse = deferred<unknown>();
    const deps = dependencies({ authenticate: () => new Promise(resolve => setTimeout(() => resolve(auth), 300)) });
    const body = vi.fn(() => parse.promise);
    const result = handleTrainerizeMessageReceipt({ header: token, body }, deps);
    await vi.advanceTimersByTimeAsync(300);
    expect(body).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(await result).toEqual(failure);
    expect(performance.now()).toBe(450);
    parse.resolve(payload);
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.enqueue).not.toHaveBeenCalled();
  });

  it("rejects oversize input immediately and authenticates before touching any body", async () => {
    fakeClock();
    const deps = dependencies();
    expect(await receive(deps, () => ({ ...payload, extra: "x".repeat(33_000) }))).toEqual({ status: 413, body: { ok: false } });
    expect(performance.now()).toBe(0);
    expect(deps.enqueue).not.toHaveBeenCalled();
    const body = vi.fn(() => { throw new Error("SECRET INPUT MUST NOT LEAK"); });
    expect(await receive(dependencies({ authenticate: async () => null }), body)).toEqual({ status: 401, body: { ok: false } });
    expect(body).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps all eight actual pending enqueue operations capped even after their responses expire", async () => {
    fakeClock();
    const commits = Array.from({ length: 8 }, () => deferred<boolean>());
    let started = 0;
    const deps = dependencies({ enqueue: vi.fn(() => commits[started++]?.promise ?? Promise.resolve(true)) });
    const pending = commits.map(() => receive(deps));
    await vi.advanceTimersByTimeAsync(450);
    expect(await Promise.all(pending)).toEqual(commits.map(() => failure));
    expect(deps.authenticate).toHaveBeenCalledTimes(8);
    expect(deps.enqueue).toHaveBeenCalledTimes(8);
    expect(await receive(deps)).toEqual(failure);
    expect(deps.authenticate).toHaveBeenCalledTimes(8);
    commits[0].resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(await receive(deps)).toEqual({ status: 200, body: { ok: true } });
    expect(deps.enqueue).toHaveBeenCalledTimes(9);
    for (const commit of commits.slice(1)) commit.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("absorbs late rejected work without leaking input, secret, or error details", async () => {
    fakeClock();
    const authentication = deferred<typeof auth>();
    const result = receive(dependencies({ authenticate: () => authentication.promise }));
    await vi.advanceTimersByTimeAsync(450);
    expect(await result).toEqual(failure);
    authentication.reject(new Error(`PRIVATE INPUT ${token} STACK ERROR`));
    await vi.advanceTimersByTimeAsync(0);
    const deps = dependencies({ enqueue: async () => { throw new Error(`PRIVATE INPUT ${token}`); } });
    expect(await receive(deps)).toEqual(failure);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears its timer on disconnect and prevents work after late authentication", async () => {
    fakeClock();
    const authentication = deferred<typeof auth>();
    const disconnected = new AbortController();
    const deps = dependencies({ authenticate: () => authentication.promise });
    const body = vi.fn(() => payload);
    const result = handleTrainerizeMessageReceipt({ header: token, body, signal: disconnected.signal }, deps);
    disconnected.abort();
    expect(await result).toEqual(failure);
    expect(vi.getTimerCount()).toBe(0);
    authentication.resolve(auth);
    await vi.advanceTimersByTimeAsync(0);
    expect(body).not.toHaveBeenCalled();
    expect(deps.enqueue).not.toHaveBeenCalled();
  });
});

async function localReceiver(deps: TrainerizeMessageReceiptDependencies) {
  const app = express();
  registerTrainerizeMessageRoutes(app, deps);
  const downstream = vi.fn((_req, res) => res.status(599).end());
  app.use(downstream);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    downstream,
    close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}
function post(port: number, body: string, options: { incomplete?: boolean; length?: number } = {}) {
  const response = deferred<{ status: number; body: string }>();
  const req = request({ hostname: "127.0.0.1", port, method: "POST", path: TRAINERIZE_MESSAGE_RECEIVER_PATH,
    headers: { "content-type": "application/json", "TR-SecretKey": token, "content-length": options.length ?? Buffer.byteLength(body) },
  }, res => {
    const chunks: Buffer[] = [];
    res.on("data", chunk => chunks.push(Buffer.from(chunk)));
    res.on("end", () => response.resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString("utf8") }));
    res.on("error", response.reject);
  });
  req.on("error", response.reject);
  if (options.incomplete) { req.flushHeaders(); if (body) req.write(body); } else req.end(body);
  return { req, response: response.promise };
}

describe("Trainerize local HTTP deadline (mocked I/O; no network latency/cold-start claim)", () => {
  it("returns 200 only after the mocked durable enqueue settles", async () => {
    const commit = deferred<boolean>();
    const entered = deferred<void>();
    const deps = dependencies({ enqueue: vi.fn(() => { entered.resolve(); return commit.promise; }) });
    const server = await localReceiver(deps);
    try {
      const outgoing = post(server.port, JSON.stringify(payload));
      let answered = false;
      void outgoing.response.then(() => { answered = true; });
      await entered.promise;
      expect(answered).toBe(false);
      commit.resolve(true);
      expect(await outgoing.response).toEqual({ status: 200, body: '{"ok":true}' });
      expect(deps.enqueue).toHaveBeenCalledWith(auth, metadata, now);
      expect(server.downstream).not.toHaveBeenCalled();
    } finally { commit.resolve(true); await server.close(); }
  });

  it("rejects a declared oversized upload without waiting for its body", async () => {
    const deps = dependencies();
    const server = await localReceiver(deps);
    try {
      const outgoing = post(server.port, "", { incomplete: true, length: 40_000 });
      expect(await outgoing.response).toEqual({ status: 413, body: '{"ok":false}' });
      expect(deps.authenticate).toHaveBeenCalledWith(token);
      expect(deps.enqueue).not.toHaveBeenCalled();
      expect(server.downstream).not.toHaveBeenCalled();
      outgoing.req.destroy();
    } finally { await server.close(); }
  });

  it("times out an actual slow upload using the budget remaining after authentication", async () => {
    let started = 0;
    let authenticated = false;
    const deps = dependencies({ authenticate: async () => {
      started = performance.now();
      await new Promise(resolve => setTimeout(resolve, 300));
      authenticated = true;
      return auth;
    } });
    const server = await localReceiver(deps);
    try {
      const outgoing = post(server.port, '{"data":', { incomplete: true, length: 1_000 });
      expect(await outgoing.response).toEqual({ status: 503, body: '{"ok":false}' });
      const elapsed = performance.now() - started;
      expect(authenticated).toBe(true);
      // Real local sockets have scheduling overhead. Exact 450 ms is tested above
      // with fake time; this rejects a second independent 450 ms parser budget.
      expect(elapsed).toBeGreaterThanOrEqual(430);
      expect(elapsed).toBeLessThan(700);
      expect(deps.enqueue).not.toHaveBeenCalled();
      expect(server.downstream).not.toHaveBeenCalled();
      outgoing.req.destroy();
    } finally { await server.close(); }
  });

  it("ignores a parser callback arriving after timeout rather than enqueueing, responding, or calling next", async () => {
    let parsed!: NextFunction;
    let parsingRequest!: Request;
    const parserEntered = deferred<void>();
    const parser = vi.spyOn(express, "json").mockImplementationOnce(() => (req, _res, next) => {
      parsingRequest = req as Request;
      parsed = next;
      parserEntered.resolve();
    });
    const deps = dependencies();
    const server = await localReceiver(deps);
    parser.mockRestore();
    try {
      const outgoing = post(server.port, JSON.stringify(payload));
      await parserEntered.promise;
      expect(await outgoing.response).toEqual({ status: 503, body: '{"ok":false}' });
      parsingRequest.body = payload;
      parsed();
      parsed(new Error(`PRIVATE INPUT ${token}`));
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(deps.enqueue).not.toHaveBeenCalled();
      expect(server.downstream).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });
});
