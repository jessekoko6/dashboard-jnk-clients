import { describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/mysql2";
import { ENV } from "../_core/env";
import { isEligibleForActiveRetentionWork } from "./service";
import { assessRetentionRisk } from "./rules";
import {
  CSM_CANONICAL_REASON_RULES, CSM_REASON_TEXTS, CSM_SOURCE_NAMES,
  buildCsmFeed, csmFeedSchema, safeCsmTimestamp, type CsmClientReadRow, type CsmReadSnapshot,
} from "./csmExportContract";
import { createCsmExportHandler, decodeCsmCursor, encodeCsmCursor, parseCsmPageRequest } from "./csmExport";
import {
  csmClientPageQuery, csmCoverageSettingsQuery, csmSourceHealthQuery,
  csmLatestMonitorRunQuery, csmJsonBoolean, readCsmPage,
} from "./csmExportRepository";

// This value exists only in synthetic tests and is never a production credential.
const KEY = "synthetic_csm_fixture_" + "A".repeat(32);
const OTHER_KEY = "synthetic_csm_fixture_" + "B".repeat(32);
const NOW = new Date("2026-11-08T12:00:00Z");
const PAST = "2026-11-08T11:00:00Z";
function row(overrides: Partial<CsmClientReadRow> = {}): CsmClientReadRow {
  return {
    clientId: "fictional-client-001", clientName: "Fictional Client",
    coachId: "fictional-coach", coachLabel: "Fictional Coach", ownerKind: "contact_owner", coachOrigin: "ghl",
    caseId: "fictional-case", riskLevel: "YELLOW", safeReasonCode: "REPEATED_SCHEDULED_MISSES",
    followUpDue: "2026-11-10T12:00:00Z", rosterImportedAt: PAST, caseUpdatedAt: PAST,
    ...overrides,
  };
}
function snapshot(rows: CsmClientReadRow[] = [row()]): CsmReadSnapshot {
  return {
    clientRows: rows, sourceRows: [{ source: "ghl_roster", status: "healthy", lastSuccessAt: PAST }],
    settings: { monitoringEnabled: true, monitoringStartedAt: PAST, weeklyEnabled: true, biweeklyEnabled: true, trackerImportedAt: PAST },
    monitorRun: { status: "succeeded", finishedAt: PAST },
  };
}
function projected(rows = [row()]) { return buildCsmFeed(snapshot(rows), { limit: 100, nextCursor: null, now: NOW }); }
function request(overrides: Record<string, unknown> = {}) {
  return { method: "GET", path: "/api/exports/csm/clients", query: {},
    headers: { authorization: `Bearer ${KEY}` }, rawHeaders: ["Authorization", `Bearer ${KEY}`], ...overrides };
}
function response() {
  const res = { status: vi.fn(), json: vi.fn(), setHeader: vi.fn(), vary: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}
async function invoke(overrides: Record<string, unknown> = {}, config = { enabled: true, readKey: KEY }, read = vi.fn().mockResolvedValue(snapshot())) {
  const handler = createCsmExportHandler({ config: () => config, now: () => NOW, loadPage: read });
  const res = response();
  await handler(request(overrides) as never, res as never);
  return { res, read, handler };
}

describe("CSM strict minimal contract", () => {
  it("projects only allowlisted fields and excludes unexpected private extras", () => {
    const privateRow = { ...row(), reason: "PRIVATE_SENTINEL", notes: "PRIVATE_SENTINEL", messageText: "PRIVATE_SENTINEL", surveyAnswers: "PRIVATE_SENTINEL", email: "PRIVATE_SENTINEL", externalId: "PRIVATE_SENTINEL" };
    const result = projected([privateRow]);
    expect(Object.keys(result.clients[0]).sort()).toEqual(["clientId", "clientName", "assignedCoach", "trafficLight", "riskReason", "followUpDate", "sourceFreshness"].sort());
    expect(JSON.stringify(result)).not.toContain("PRIVATE_SENTINEL");
    expect(result.clients[0].trafficLight).toBe("YELLOW");
    expect(result.clients[0].followUpDate).toBe("2026-11-10T12:00:00.000Z");
    expect(result.sources.map(source => source.source)).toEqual(CSM_SOURCE_NAMES);
    expect(result.sources[0].ageSeconds).toBe(3600);
  });
  it("includes unassessed active clients with null assessment and dates", () => {
    const result = projected([row({ caseId: null })]).clients[0];
    expect(result.trafficLight).toBeNull(); expect(result.riskReason).toBeNull();
    expect(result.followUpDate).toBeNull(); expect(result.sourceFreshness.caseUpdatedAt).toBeNull();
    expect(result.sourceFreshness.rosterImportedAt).not.toBeNull();
  });
  it.each(Object.entries(CSM_REASON_TEXTS))("uses only fixed text for %s", (code, text) => {
    const risk = code === "REPEATED_SCHEDULED_MISSES" ? "YELLOW" : code === "HEAD_COACH_REVIEW" ? "RED" : code === "SCHEDULE_OR_DATA_UNVERIFIED" ? "INSUFFICIENT DATA" : "GREEN";
    expect(projected([row({ riskLevel: risk, safeReasonCode: code })]).clients[0].riskReason).toEqual({ code, text });
  });
  it.each(["PRIVATE_RAW_REASON", "__proto__", "constructor", null])("falls back safely on unknown code %s", code => {
    expect(projected([row({ safeReasonCode: code })]).clients[0].riskReason?.code).toBe("DASHBOARD_REVIEW");
  });
  it("does not convert mismatched code into a new traffic light", () => {
    const result = projected([row({ riskLevel: "RED", safeReasonCode: "CASE_RESOLVED" })]).clients[0];
    expect(result.trafficLight).toBe("RED"); expect(result.riskReason?.code).toBe("DASHBOARD_REVIEW");
    expect(() => projected([row({ riskLevel: "OTHER" })])).toThrow("CSM feed unavailable.");
  });
  it.each([
    ["contact_owner", "ghl", "GHL_CONTACT_OWNER"], ["custom_field", "ghl", "GHL_CUSTOM_FIELD"],
    ["missing", "client_tracker_baseline", "TRACKER_REFERENCE"], ["unknown", "missing", "UNKNOWN"],
  ])("preserves coach provenance %s/%s", (kind, origin, expected) => {
    expect(projected([row({ ownerKind: kind, coachOrigin: origin })]).clients[0].assignedCoach.source).toBe(expected);
  });
  it.each([{ coachId: "ghl_unassigned_head_only" }, { coachLabel: null }, { coachLabel: " " }, { coachId: "" }])("does not invent missing coach mappings", overrides => {
    expect(projected([row(overrides)]).clients[0].assignedCoach).toEqual({ id: null, name: null, source: "UNASSIGNED" });
  });
  it("reports unknown coverage without converting omissions to misses or percentages", () => {
    const data = snapshot();
    data.sourceRows.push({ source: "private_messages", status: "healthy", lastSuccessAt: PAST });
    data.sourceRows.push({ source: "trainerize", status: "error", lastSuccessAt: "2026-11-09T12:00:00Z" });
    data.settings.weeklyEnabled = "true"; data.monitorRun = null;
    const result = buildCsmFeed(data, { now: NOW, limit: 100, nextCursor: null });
    expect(result.coverage.checkins.weeklyEnabled).toBeNull();
    expect(result.coverage.checkins.latestRunStatus).toBe("unknown");
    expect(result.coverage.checkins.monthlyPhaseCoverage).toBe("not_verified");
    expect(result.coverage.checkins.coveragePercent).toBeNull();
    expect(result.coverage.checkins.perClientCoverageVerified).toBeNull();
    expect(result.coverage.clientTracker).toMatchObject({ ongoingSync: false, role: "reference_baseline" });
    expect(result.sources[3]).toMatchObject({ status: "error", lastSuccessAt: null, ageSeconds: null });
    expect(JSON.stringify(result)).not.toContain("private_messages");
  });
  it.each([undefined, null, "2026-02-30T10:00:00Z", "bad date", "2026-11-08", 0, {}, new Date(NaN), "2026-11-09T12:00:00Z"])("rejects invalid or future freshness %s", value => {
    expect(safeCsmTimestamp(value, NOW)).toBeNull();
  });
  it("normalizes offset timestamps and valid date objects", () => {
    expect(safeCsmTimestamp("2026-11-08T06:00:00-05:00", NOW)).toBe("2026-11-08T11:00:00.000Z");
    expect(safeCsmTimestamp(new Date(PAST), NOW)).toBe("2026-11-08T11:00:00.000Z");
  });
  it("rejects extra output fields, mismatched fixed text and fabricated coverage", () => {
    const output = projected();
    expect(csmFeedSchema.safeParse({ ...output, notes: "private" }).success).toBe(false);
    const poisoned = structuredClone(output); poisoned.clients[0].riskReason!.text = "private" as never;
    expect(csmFeedSchema.safeParse(poisoned).success).toBe(false);
    const invented = structuredClone(output); invented.coverage.checkins.coveragePercent = 100 as never;
    expect(csmFeedSchema.safeParse(invented).success).toBe(false);
  });
  it("bounds projection to requested page", () => {
    expect(buildCsmFeed(snapshot([row(), row({ clientId: "fictional-client-002" })]), { limit: 1, nextCursor: "synthetic-cursor", now: NOW }).clients).toHaveLength(1);
  });
  it("does not drift from existing canonical scoring strings", () => {
    const ruleSource = readFileSync("server/retention/rules.ts", "utf8");
    for (const rule of CSM_CANONICAL_REASON_RULES) expect(ruleSource).toContain(rule.reason);
    expect(assessRetentionRisk({ cycles: [], evidence: [] }).riskLevel).toBe("INSUFFICIENT DATA");
  });
});

describe("CSM GET gate and terminal pagination", () => {
  it.each([{ enabled: false, readKey: KEY }, { enabled: true, readKey: "" }, { enabled: true, readKey: "too-short" }])("fails closed before any data access", async config => {
    const { res, read } = await invoke({}, config);
    expect(res.status).toHaveBeenCalledWith(503); expect(read).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  });
  it.each(["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])("rejects %s without source calls", async method => {
    const { res, read } = await invoke({ method });
    expect(res.status).toHaveBeenCalledWith(405); expect(read).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith("Allow", "GET");
  });
  it.each([
    { headers: {}, rawHeaders: [] },
    { headers: { authorization: `Bearer ${OTHER_KEY}` } },
    { headers: { authorization: `Bearer ${KEY} ` } },
    { rawHeaders: ["Authorization", `Bearer ${KEY}`, "authorization", `Bearer ${KEY}`] },
    { headers: { cookie: "synthetic_staff_cookie" }, rawHeaders: ["Cookie", "synthetic_staff_cookie"] },
  ])("rejects absent/wrong/duplicate credentials; no staff fallback", async overrides => {
    const { res, read } = await invoke(overrides);
    expect(res.status).toHaveBeenCalledWith(401); expect(read).not.toHaveBeenCalled();
  });
  it("uses only dedicated exact true env flag and never a platform key fallback", () => {
    expect(ENV.csmExportEnabled).toBe(false); expect(ENV.csmExportReadKey).toBe("");
    const source = readFileSync("server/_core/env.ts", "utf8");
    expect(source).toContain('process.env.JNK_CSM_EXPORT_ENABLED === "true"');
  });
  it.each([{ limit: "0" }, { limit: "201" }, { limit: "1000" }, { limit: ["1", "2"] }, { cursor: "garbage" }, { token: "synthetic" }, { filter: "all" }])("rejects malformed or token-bearing queries", async query => {
    const { res, read } = await invoke({ query });
    expect(res.status).toHaveBeenCalledWith(400); expect(read).not.toHaveBeenCalled();
  });
  it("validates default/max limits and signed cursors with rotation separation", () => {
    expect(parseCsmPageRequest({}, KEY)).toEqual({ limit: 100, afterId: null });
    const cursor = encodeCsmCursor("fictional-client-001", KEY);
    expect(parseCsmPageRequest({ limit: "200", cursor }, KEY)).toEqual({ limit: 200, afterId: "fictional-client-001" });
    expect(() => decodeCsmCursor(cursor, OTHER_KEY)).toThrow();
    expect(() => decodeCsmCursor(cursor + "x", KEY)).toThrow();
    expect(() => encodeCsmCursor("bad/id", KEY)).toThrow();
  });
  it("produces a final null cursor without wrapping and verifies forward pages", async () => {
    const rows = [row(), row({ clientId: "fictional-client-002" }), row({ clientId: "fictional-client-003" })];
    const loadPage = vi.fn().mockImplementation(async ({ limit, afterId }) => snapshot(rows.filter(item => !afterId || item.clientId > afterId).slice(0, limit + 1)));
    const handler = createCsmExportHandler({ config: () => ({ enabled: true, readKey: KEY }), now: () => NOW, loadPage });
    const first = response(); await handler(request({ query: { limit: "2" } }) as never, first as never);
    const firstBody = first.json.mock.calls[0][0]; expect(firstBody.clients).toHaveLength(2); expect(firstBody.nextCursor).toBeTruthy();
    const second = response(); await handler(request({ query: { limit: "2", cursor: firstBody.nextCursor } }) as never, second as never);
    expect(second.json.mock.calls[0][0].clients[0].clientId).toBe("fictional-client-003");
    expect(second.json.mock.calls[0][0].nextCursor).toBeNull();
  });
  it.each([[row(), row()], [row({ clientId: "fictional-client-002" }), row()]])("fails closed on duplicate/out-of-order pages", async rows => {
    const { res } = await invoke({}, undefined, vi.fn().mockResolvedValue(snapshot(rows)));
    expect(res.status).toHaveBeenCalledWith(503);
  });
  it("does not leak data when the key or enabled state changes during read", async () => {
    const config = { enabled: true, readKey: KEY };
    const { res } = await invoke({}, config, vi.fn().mockImplementation(async () => { config.enabled = false; return snapshot(); }));
    expect(res.status).toHaveBeenCalledWith(503);
    expect(JSON.stringify(res.json.mock.calls)).not.toContain("Fictional Client");
  });
  it("bounds simultaneous and per-minute authenticated reads", async () => {
    let resolve!: (data: CsmReadSnapshot) => void;
    const promise = new Promise<CsmReadSnapshot>(done => { resolve = done; });
    const read = vi.fn().mockReturnValue(promise);
    const handler = createCsmExportHandler({ config: () => ({ enabled: true, readKey: KEY }), now: () => NOW, loadPage: read });
    const a = handler(request() as never, response() as never); const b = handler(request() as never, response() as never);
    const c = response(); await handler(request() as never, c as never);
    expect(c.status).toHaveBeenCalledWith(429); expect(read).toHaveBeenCalledTimes(2);
    resolve(snapshot()); await Promise.all([a, b]);
    const fast = createCsmExportHandler({ config: () => ({ enabled: true, readKey: KEY }), now: () => NOW, loadPage: vi.fn().mockResolvedValue(snapshot([])) });
    for (let i = 0; i < 30; i++) await fast(request() as never, response() as never);
    const limited = response(); await fast(request() as never, limited as never);
    expect(limited.status).toHaveBeenCalledWith(429); expect(limited.setHeader).toHaveBeenCalledWith("Retry-After", "60");
  });
  it("returns only generic source-error content without logging", async () => {
    const logger = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { res } = await invoke({}, undefined, vi.fn().mockRejectedValue(new Error("PRIVATE_DATABASE_TOKEN_SENTINEL")));
      expect(res.json).toHaveBeenCalledWith({ error: { code: "FEED_UNAVAILABLE", message: "Feed unavailable." } });
      expect(logger).not.toHaveBeenCalled();
    } finally { logger.mockRestore(); }
  });
  it("executes real Express route over loopback with a mocked source only", async () => {
    const app = express(); const read = vi.fn().mockResolvedValue(snapshot());
    app.all("/api/exports/csm/clients", createCsmExportHandler({ config: () => ({ enabled: true, readKey: KEY }), now: () => NOW, loadPage: read }));
    const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address() as { port: number };
      const url = `http://127.0.0.1:${address.port}/api/exports/csm/clients`;
      const unauthorized = await fetch(url); expect(unauthorized.status).toBe(401); expect(read).not.toHaveBeenCalled();
      const good = await fetch(url, { headers: { Authorization: `Bearer ${KEY}` } });
      expect(good.status).toBe(200); expect(good.headers.get("cache-control")).toBe("private, no-store");
      expect(good.headers.get("access-control-allow-origin")).toBeNull();
      expect(csmFeedSchema.safeParse(await good.json()).success).toBe(true);
      const head = await fetch(url, { method: "HEAD" }); expect(head.status).toBe(405);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});

describe("CSM minimal SELECTs and diagnostic guards", () => {
  const db = drizzle.mock();
  it("compiles only bounded SELECTs with scalar metadata and exact-byte keyset comparisons", () => {
    const query = csmClientPageQuery(db, { limit: 100, afterId: "fictional-client-001" }).toSQL();
    expect(query.sql).toMatch(/^select /i); expect(query.sql).toContain("left join");
    expect(query.sql).toContain("json_type"); expect(query.sql).toContain("BOOLEAN");
    expect(query.sql).toContain("coalesce"); expect(query.sql).toContain("as binary");
    expect(query.params).toContain("fictional-client-001"); expect(query.params).toContain(101);
    expect(query.sql).not.toMatch(/email|phone|draft|confirmedIntent|retention_evidence|trainerize_message|insight|profileLink/i);
    const rawSelections = query.sql.slice(0, query.sql.indexOf(" from "));
    expect(rawSelections).not.toMatch(/`retention_cases`\.`reason`,/);
    expect(rawSelections).toContain("case"); expect(rawSelections).toContain("REPEATED_SCHEDULED_MISSES");
    expect(query.params.filter(p => p === "HEAD_COACH_REVIEW")).toHaveLength(2);
    for (const compile of [csmCoverageSettingsQuery, csmSourceHealthQuery, csmLatestMonitorRunQuery]) {
      const compiled = compile(db).toSQL();
      expect(compiled.sql).toMatch(/^select /); expect(compiled.sql).not.toMatch(/safeDetail|lastError|description|mapping|spreadsheetId|email|\.\*/);
    }
  });
  it.each([true, false, undefined, null, "false", "true", 0, 1])("keeps existing eligibility semantics for marker %s", marker => {
    expect(isEligibleForActiveRetentionWork({ eligibility: "active", sourceSnapshot: { source: "ghl", rosterPresent: marker } })).toBe(marker !== false);
    for (const eligibility of ["paused", "cancelled", "completed", "unknown"] as const) expect(isEligibleForActiveRetentionWork({ eligibility, sourceSnapshot: { source: "ghl", rosterPresent: marker } })).toBe(false);
  });
  it("normalizes driver scalar JSON booleans without numeric coercion", () => {
    for (const value of [true, "true"]) expect(csmJsonBoolean(value)).toBe(true);
    for (const value of [false, "false"]) expect(csmJsonBoolean(value)).toBe(false);
    for (const value of [1, 0, "0", "1", "TRUE", null, undefined, {}]) expect(csmJsonBoolean(value)).toBeNull();
  });
  it("runs repository against a SELECT-only double and makes no writes", async () => {
    const data = [snapshot().clientRows, snapshot().sourceRows,
      [{ key: "verified_checkin_monitor", active: "true", weekly: "true", biweekly: "false" }, { key: "monitoring_started_at", baselineAt: PAST }, { key: "tracker_coach_baseline", importedAt: PAST }],
      [{ status: "succeeded", finishedAt: new Date(PAST) }]];
    const writes = vi.fn(() => { throw new Error("Unexpected write"); });
    let selects = 0;
    const fakeDb = { select: vi.fn(() => {
      const result = data[selects++];
      const chain: Record<string, unknown> = {};
      for (const name of ["from", "leftJoin", "where", "orderBy"]) chain[name] = () => chain;
      chain.limit = () => Promise.resolve(result);
      return chain;
    }), insert: writes, update: writes, delete: writes, transaction: writes, execute: writes };
    const result = await readCsmPage({ limit: 100, afterId: null }, fakeDb as never);
    expect(selects).toBe(4); expect(writes).not.toHaveBeenCalled();
    expect(result.settings).toMatchObject({ monitoringEnabled: true, weeklyEnabled: true, biweeklyEnabled: false, trackerImportedAt: PAST });
  });
  it("protects feed bodies in both diagnostic collectors and keeps header redaction", () => {
    const vite = readFileSync("vite.config.ts", "utf8");
    expect(vite).not.toContain("debug-collector");
    expect(vite).not.toContain("/__manus__/logs");
    const index = readFileSync("server/_core/index.ts", "utf8");
    expect(index.indexOf("registerCsmExportRoutes(app)")).toBeLessThan(index.indexOf('app.use(express.json'));
    const repository = readFileSync("server/retention/csmExportRepository.ts", "utf8");
    expect(repository).not.toMatch(/\.(insert|update|delete|transaction)\s*\(|fetch\s*\(|invokeLLM|reassessClient|syncGhl|authenticateRequest/);
  });
});
