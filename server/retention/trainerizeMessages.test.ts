import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig, MySqlDialect } from "drizzle-orm/mysql-core";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { retentionTrainerizeMessageKeys, retentionTrainerizeMessageReceipts, retentionTrainerizeMessageTexts } from "../../drizzle/schema";
import type { LiveAccess } from "./access";
import { sha256 } from "./security";
const mocks = vi.hoisted(() => ({ getDb: vi.fn(), setSourceHealth: vi.fn() }));
vi.mock("../db", () => ({ getDb: mocks.getDb }));
vi.mock("./service", () => ({ setSourceHealth: mocks.setSourceHealth }));
import {
  handleTrainerizeMessageReceipt, validateTrainerizeMessageEvent, isPositiveTrainerizeMessageId,
  trainerizeMessageSetup, getTrainerizeMessageInbox, importTrainerizeMessageKey,
  revokeTrainerizeMessageKey, parseTrainerizeMessageCursor, encodeTrainerizeMessageCursor,
  trainerizeMessageOwnerName, isTrainerizeMessageClientCurrent, registerTrainerizeMessageRoutes,
  verifyTrainerizeMessageDetail, TRAINERIZE_MESSAGE_RECEIVER_PATH,
} from "./trainerizeMessages";
import { authenticateTrainerizeMessageKey } from "./trainerizeMessageKeys";

const groupId = "fixture-group";
const keyId = "11111111-1111-4111-8111-111111111111";
const head: LiveAccess = { role: "head_coach", membershipId: "membership-fixture", coachId: null, name: "Synthetic Head", email: null };
const auth = { keyId, groupId };
const token = `trm_${"a".repeat(43)}`;
const providerToken = "0123456789abcdef0123456789abcdef";
const invalidTokens: unknown[] = [
  undefined, null, 123, true, {}, [], "", "a".repeat(15), "a".repeat(257),
  ` ${providerToken}`, `${providerToken} `, `${providerToken}\n`, `${providerToken}\r`,
  `${providerToken}\t`, `${providerToken}\0`, `0123456789abcdef 0123456789abcdef`,
  `Bearer ${providerToken}`, `${providerToken}\u00a0`, `${providerToken}é`, `${providerToken}.`,
];
const now = new Date("2026-11-01T17:00:00.123Z");
function event(overrides: Record<string, unknown> = {}) {
  return { eventType: "msg.received", data: { userID: 100, messageID: 200, threadID: 300,
    fromUser: { userID: 400, name: "MUST NOT STORE NAME" },
    body: "MUST NOT STORE BODY", messageExcerpt: "MUST NOT STORE EXCERPT" }, ...overrides };
}
function chain(value: unknown) {
  const query: Record<string, unknown> = {};
  for (const name of ["from", "where", "limit", "for", "orderBy", "groupBy", "innerJoin", "set", "values", "onDuplicateKeyUpdate"]) query[name] = vi.fn(() => query);
  query.then = (resolve: (value: unknown) => void) => Promise.resolve(value).then(resolve);
  return query;
}
function dbFixture(selectRows: unknown[] = []) {
  const select = chain(selectRows);
  const insert = chain([{ affectedRows: 1 }]);
  const update = chain([{ affectedRows: 1 }]);
  const db = { select: vi.fn(() => select), insert: vi.fn(() => insert), update: vi.fn(() => update), transaction: vi.fn() };
  db.transaction.mockImplementation(async fn => fn(db));
  return { db, select, insert, update };
}
beforeEach(() => {
  vi.stubEnv("TRAINERIZE_GROUP_ID", groupId);
  vi.stubEnv("TRAINERIZE_API_TOKEN", "fixture-token-not-live");
  mocks.getDb.mockReset(); mocks.setSourceHealth.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("Trainerize incoming event validation and metadata minimization", () => {
  it("accepts either envelope but rejects contradictions and unknown event names", () => {
    expect(validateTrainerizeMessageEvent(event(), groupId)).toEqual({ groupId, messageId: "200", threadId: "300", senderId: "400", recipientId: "100" });
    expect(validateTrainerizeMessageEvent({ type: "msg.received", data: event().data }, groupId)).not.toBeNull();
    expect(validateTrainerizeMessageEvent(event({ type: "msg.received" }), groupId)).not.toBeNull();
    for (const candidate of [event({ type: "msg.sent" }), event({ eventType: "other" }), event({ eventType: undefined }), event({ type: null })]) {
      expect(validateTrainerizeMessageEvent(candidate, groupId)).toBeNull();
    }
  });
  it("does not confuse recipient userID with sender fromUser.userID", () => {
    const metadata = validateTrainerizeMessageEvent(event(), groupId);
    expect(metadata?.senderId).toBe("400");
    expect(metadata).not.toHaveProperty("userID");
    const text = JSON.stringify(metadata);
    expect(text).not.toContain("MUST NOT STORE");
    expect(Object.keys(metadata!)).toEqual(["groupId", "messageId", "threadId", "senderId", "recipientId"]);
  });
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "200", true, null, NaN, Infinity])("rejects non-real positive IDs: %s", bad => {
    expect(isPositiveTrainerizeMessageId(bad)).toBe(false);
    for (const field of ["messageID", "threadID", "userID"] as const) {
      expect(validateTrainerizeMessageEvent(event({ data: { ...event().data, [field]: bad } }), groupId)).toBeNull();
    }
    expect(validateTrainerizeMessageEvent(event({ data: { ...event().data, fromUser: { userID: bad } } }), groupId)).toBeNull();
  });
  it("checks every supplied group identifier at both envelope and data levels", () => {
    expect(validateTrainerizeMessageEvent(event({ groupID: groupId }), groupId)).not.toBeNull();
    expect(validateTrainerizeMessageEvent(event({ data: { ...event().data, groupID: groupId } }), groupId)).not.toBeNull();
    for (const value of ["wrong-group", "", null, { id: groupId }]) {
      expect(validateTrainerizeMessageEvent(event({ groupID: value }), groupId)).toBeNull();
      expect(validateTrainerizeMessageEvent(event({ data: { ...event().data, groupId: value } }), groupId)).toBeNull();
    }
    expect(validateTrainerizeMessageEvent(event({ groupID: groupId, data: { ...event().data, groupID: "other" } }), groupId)).toBeNull();
  });
  it("schema has no receipt text/payload/name fields and has durable group/message unique dedupe", () => {
    expect(Object.keys(getTableColumns(retentionTrainerizeMessageReceipts))).toEqual([
      "id", "groupId", "messageId", "threadId", "senderId", "recipientId", "keyId", "receivedAt", "status", "attemptCount", "nextAttemptAt", "leaseToken", "leaseExpiresAt", "processedAt",
    ]);
    const indices = getTableConfig(retentionTrainerizeMessageReceipts).indexes;
    expect(indices.some(index => index.config.unique && index.config.columns.map(column => "name" in column ? column.name : "").join(",") === "groupId,messageId")).toBe(true);
    expect(getTableConfig(retentionTrainerizeMessageKeys).indexes.some(index => index.config.unique && index.config.columns.some(column => "name" in column && column.name === "activeGroupId"))).toBe(true);
    expect(Object.keys(getTableColumns(retentionTrainerizeMessageTexts))).toEqual(["receiptId", "clientId", "messageAt", "text"]);
  });
});

describe("auth-first durable receipt boundary", () => {
  it("never reads/serializes untrusted body before authentication", async () => {
    const body = vi.fn(() => { throw new Error("body leaked"); });
    const enqueue = vi.fn();
    const result = await handleTrainerizeMessageReceipt({ header: "bad", body }, { authenticate: async () => null, enqueue, now: () => now });
    expect(result.status).toBe(401); expect(body).not.toHaveBeenCalled(); expect(enqueue).not.toHaveBeenCalled();
  });
  it("acknowledges only after enqueue resolves and discards body/name/excerpts", async () => {
    const order: string[] = [];
    const enqueue = vi.fn(async () => { order.push("durably-enqueued"); return true; });
    const result = await handleTrainerizeMessageReceipt({ header: token, body: () => event() }, {
      authenticate: async () => { order.push("authenticated"); return auth; }, enqueue, now: () => now,
    });
    order.push("acknowledged");
    expect(order).toEqual(["authenticated", "durably-enqueued", "acknowledged"]);
    expect(enqueue).toHaveBeenCalledWith(auth, { groupId, messageId: "200", threadId: "300", senderId: "400", recipientId: "100" }, now);
    expect(result).toEqual({ status: 200, body: { ok: true } });
  });
  it("returns generic failures for enqueue errors, invalid data, revoked key and oversized body", async () => {
    const deps = { authenticate: async () => auth, enqueue: vi.fn(async () => true), now: () => now };
    expect((await handleTrainerizeMessageReceipt({ header: token, body: () => ({ invalid: true }) }, deps)).status).toBe(400);
    expect((await handleTrainerizeMessageReceipt({ header: token, body: () => event({ large: "x".repeat(33_000) }) }, deps)).status).toBe(413);
    expect(deps.enqueue).not.toHaveBeenCalled();
    deps.enqueue.mockResolvedValueOnce(false);
    expect((await handleTrainerizeMessageReceipt({ header: token, body: () => event() }, deps)).status).toBe(401);
    deps.enqueue.mockRejectedValueOnce(new Error("SECRET BODY TOKEN"));
    const failed = await handleTrainerizeMessageReceipt({ header: token, body: () => event() }, deps);
    expect(failed).toEqual({ status: 503, body: { ok: false } });
  });
  it("replayed metadata converges under the database group/message uniqueness contract", async () => {
    const stored = new Map();
    const enqueue = vi.fn(async (_auth, metadata, at) => {
      const dedupe = `${metadata.groupId}/${metadata.messageId}`;
      if (!stored.has(dedupe)) stored.set(dedupe, { ...metadata, keyId, receivedAt: at });
      return true;
    });
    const deps = { authenticate: async () => auth, enqueue, now: () => now };
    await Promise.all(Array.from({ length: 3 }, () => handleTrainerizeMessageReceipt({ header: token, body: () => event() }, deps)));
    expect(stored.size).toBe(1); expect(JSON.stringify([...stored.values()])).not.toContain("MUST NOT STORE");
  });
});

describe("route-local parser security", () => {
  it("authenticates before malformed JSON parse and sanitizes parse/size errors", async () => {
    const { db } = dbFixture([{ id: keyId, digest: sha256(token) }]);
    mocks.getDb.mockResolvedValue(db);
    const app = express(); registerTrainerizeMessageRoutes(app);
    // Match parent placement: global large parser is after the dedicated route.
    app.use(express.json({ limit: "30mb" }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${TRAINERIZE_MESSAGE_RECEIVER_PATH}`;
    try {
      const unauth = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: '{"SENSITIVE":' });
      expect(unauth.status).toBe(401); expect(await unauth.text()).toBe('{"ok":false}');
      const otherHeader = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-webhook-secret": token }, body: '{"SENSITIVE":' });
      expect(otherHeader.status).toBe(401); expect(await otherHeader.text()).toBe('{"ok":false}');
      const bad = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "TR-SecretKey": token }, body: '{"SENSITIVE":' });
      expect(bad.status).toBe(400); expect(await bad.text()).toBe('{"ok":false}');
      const huge = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "TR-SecretKey": token }, body: JSON.stringify({ text: "x".repeat(34_000) }) });
      expect(huge.status).toBe(413); expect(await huge.text()).toBe('{"ok":false}');
      expect(db.insert).not.toHaveBeenCalled();
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});

describe("Head Coach access, dedicated digest keys and private inbox", () => {
  it.each(["coach", "pending"] as const)("denies %s before any data or key query", async role => {
    const access = { ...head, role };
    await expect(trainerizeMessageSetup(access)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getTrainerizeMessageInbox(access)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(importTrainerizeMessageKey(access, providerToken)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(importTrainerizeMessageKey(access, "invalid")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(revokeTrainerizeMessageKey(access, keyId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("denies a fabricated Head Coach lacking membership before querying", async () => {
    await expect(getTrainerizeMessageInbox({ ...head, membershipId: null })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(importTrainerizeMessageKey({ ...head, membershipId: null }, providerToken)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(importTrainerizeMessageKey({ ...head, membershipId: null }, "invalid")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it.each([providerToken, providerToken.toUpperCase(), "A".repeat(16), "z_-".repeat(85) + "z", token])("imports accepted exact tokens and persists only their digest (case %$)", async accepted => {
    const { db, insert } = dbFixture(); mocks.getDb.mockResolvedValue(db);
    const value = await importTrainerizeMessageKey(head, accepted);
    expect(value.keyId).toMatch(/^[0-9a-f-]{36}$/);
    const saved = (insert.values as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(saved).toEqual({ id: value.keyId, digest: sha256(accepted), activeGroupId: groupId, groupId, issuedByMembershipId: head.membershipId });
    expect(JSON.stringify(saved)).not.toContain(accepted);
    expect(JSON.stringify(value)).not.toContain(accepted);
    expect(Object.keys(value)).toEqual(["keyId"]);
    expect(db.select).not.toHaveBeenCalled(); expect(db.update).not.toHaveBeenCalled();
  });
  it.each(invalidTokens)("rejects malformed import and header before database access (case %$)", async invalid => {
    await expect(importTrainerizeMessageKey(head, invalid as string)).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Invalid receiver key." });
    expect(await authenticateTrainerizeMessageKey(invalid as string)).toBeNull();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("unique-slot conflicts do not silently replace an active key", async () => {
    const { db, insert } = dbFixture();
    insert.then = (_resolve: unknown, reject: (value: unknown) => void) => Promise.reject({ code: "ER_DUP_ENTRY" }).catch(reject);
    mocks.getDb.mockResolvedValue(db);
    await expect(importTrainerizeMessageKey(head, providerToken)).rejects.toMatchObject({ code: "CONFLICT", message: "Revoke the existing receiver key before importing another." });
    expect(db.update).not.toHaveBeenCalled();
  });
  it("never echoes database errors containing the submitted synthetic token", async () => {
    const { db, insert } = dbFixture();
    insert.then = (_resolve: unknown, reject: (value: unknown) => void) => Promise.reject(new Error(providerToken)).catch(reject);
    mocks.getDb.mockResolvedValue(db);
    await expect(importTrainerizeMessageKey(head, providerToken)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: "Receiver setup is unavailable.", cause: undefined });
  });
  it("revocation clears the unique active slot and new receipt authentication fails", async () => {
    const { db, update } = dbFixture(); mocks.getDb.mockResolvedValue(db);
    await revokeTrainerizeMessageKey(head, keyId);
    expect((update.set as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ activeGroupId: null, revokedByMembershipId: head.membershipId });
    expect(await authenticateTrainerizeMessageKey(providerToken)).toBeNull();
    expect(await authenticateTrainerizeMessageKey("Bearer fixture-ghl-secret")).toBeNull();
  });
  it("accepts exact provider32hex digest without normalization and never returns the digest", async () => {
    const { db } = dbFixture([{ id: keyId, digest: sha256(providerToken) }]); mocks.getDb.mockResolvedValue(db);
    expect(await authenticateTrainerizeMessageKey(providerToken)).toEqual(auth);
    expect(await authenticateTrainerizeMessageKey("1123456789abcdef0123456789abcdef")).toBeNull();
    expect(await authenticateTrainerizeMessageKey(providerToken.toUpperCase())).toBeNull();
    expect(await authenticateTrainerizeMessageKey(token)).toBeNull();
  });
  it("preserves exact accepted legacy trm_ digests without provisioning them", async () => {
    const { db } = dbFixture([{ id: keyId, digest: sha256(token) }]); mocks.getDb.mockResolvedValue(db);
    expect(await authenticateTrainerizeMessageKey(token)).toEqual(auth);
    expect(await authenticateTrainerizeMessageKey(`trm_${"b".repeat(43)}`)).toBeNull();
  });
  it("allows a new import only after explicitly revoking local acceptance", async () => {
    const { db, insert, update } = dbFixture();
    let saved: Record<string, unknown> | null = null;
    insert.then = (resolve: (value: unknown) => void, reject: (value: unknown) => void) => {
      if (saved?.activeGroupId) return Promise.reject({ code: "ER_DUP_ENTRY" }).catch(reject);
      saved = (insert.values as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0];
      return Promise.resolve([{ affectedRows: 1 }]).then(resolve);
    };
    update.then = (resolve: (value: unknown) => void) => {
      Object.assign(saved!, (update.set as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]);
      return Promise.resolve([{ affectedRows: 1 }]).then(resolve);
    };
    mocks.getDb.mockResolvedValue(db);
    const first = await importTrainerizeMessageKey(head, providerToken);
    await expect(importTrainerizeMessageKey(head, token)).rejects.toMatchObject({ code: "CONFLICT" });
    await revokeTrainerizeMessageKey(head, first.keyId);
    const second = await importTrainerizeMessageKey(head, token);
    expect(second.keyId).not.toBe(first.keyId);
    expect(saved).toMatchObject({ id: second.keyId, digest: sha256(token), activeGroupId: groupId });
  });
  it("validates stable cursors and max25 before data queries", async () => {
    const encoded = encodeTrainerizeMessageCursor({ receivedAt: now, id: keyId });
    expect(parseTrainerizeMessageCursor(encoded)).toEqual({ at: now, id: keyId });
    for (const value of ["'; DROP TABLE x; --", "a".repeat(257), Buffer.from(JSON.stringify({ at: "garbage", id: keyId })).toString("base64url")]) {
      expect(() => parseTrainerizeMessageCursor(value)).toThrow("Invalid message cursor");
    }
    for (const limit of [0, 26, 1.5, NaN]) await expect(getTrainerizeMessageInbox(head, { limit })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("does not label tracker/custom-field coaches as current GHL owners", () => {
    for (const sourceOwnerKind of ["tracker", "custom_field", "unresolved", undefined]) {
      expect(trainerizeMessageOwnerName({ sourceOwnerKind, sourceOwnerLabel: "Not an owner" })).toBe("Unassigned · Head Coach review");
    }
    expect(trainerizeMessageOwnerName({ sourceOwnerKind: "contact_owner", sourceOwnerLabel: " Synthetic Owner " })).toBe("Synthetic Owner");
    expect(trainerizeMessageOwnerName(null)).toBe("Unassigned · Head Coach review");
  });
  it("rechecks current eligibility and source mapping in the inbox query and strips source metadata", async () => {
    const rows = Array.from({ length: 3 }, (_, index) => ({ id: index === 0 ? keyId : `22222222-2222-4222-8222-22222222222${index}`,
      receivedAt: now, messageAt: null, text: "Synthetic verified text", clientId: "internal-client", clientName: "Synthetic Client",
      sourceSnapshot: { rosterPresent: true, sourceOwnerKind: "contact_owner", sourceOwnerLabel: "Synthetic Owner", externalId: "MUST NOT RETURN" } }));
    const { db, select } = dbFixture(rows); mocks.getDb.mockResolvedValue(db);
    const inbox = await getTrainerizeMessageInbox(head, { limit: 2 });
    expect(inbox.items).toHaveLength(2); expect(inbox.nextCursor).not.toBeNull();
    expect(inbox.items[0]).toEqual({ id: keyId, clientId: "internal-client", clientName: "Synthetic Client", ownerName: "Synthetic Owner",
      receivedAt: now.toISOString(), messageAt: null, text: "Synthetic verified text" });
    expect(JSON.stringify(inbox)).not.toContain("MUST NOT RETURN"); expect(JSON.stringify(inbox)).not.toContain("sourceSnapshot");
    const condition = new MySqlDialect().sqlToQuery((select.where as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(condition.sql).toContain("json_extract"); expect(condition.sql).toContain("rosterPresent");
    expect(condition.sql).toContain("json_type"); expect(condition.sql).toContain("json_unquote");
    expect(condition.sql).toContain("'BOOLEAN'"); expect(condition.sql).toContain("'false'");
    expect(condition.sql).not.toContain("coalesce(json_extract");
    expect(condition.params).toContain("active"); expect(condition.params).toContain("processed");
    expect(select.innerJoin).toHaveBeenCalledTimes(3);
    expect(select.limit).toHaveBeenCalledWith(3);
    const sourceJoin = new MySqlDialect().sqlToQuery((select.innerJoin as ReturnType<typeof vi.fn>).mock.calls[2][1]);
    expect(sourceJoin.params).toContain("trainerize"); expect(sourceJoin.sql).toContain("senderId"); expect(sourceJoin.sql).toContain("externalId");
  });
  it("uses parameterized date plus ID cursor ties and queries newest first", async () => {
    const { db, select } = dbFixture(); mocks.getDb.mockResolvedValue(db);
    await getTrainerizeMessageInbox(head, { cursor: encodeTrainerizeMessageCursor({ receivedAt: now, id: keyId }) });
    const condition = new MySqlDialect().sqlToQuery((select.where as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(condition.params).toContain(keyId); expect(condition.params).toContain(now.toISOString().slice(0, -1).replace("T", " "));
    expect(condition.sql).not.toContain(keyId); expect(condition.sql).toContain("receivedAt");
    const ordering = (select.orderBy as ReturnType<typeof vi.fn>).mock.calls[0].map(value => new MySqlDialect().sqlToQuery(value).sql);
    expect(ordering).toEqual(expect.arrayContaining([expect.stringContaining("receivedAt` desc"), expect.stringContaining("id` desc")]));
  });
  it("excludes inactive and explicitly no-longer-current clients on every eligibility check", () => {
    expect(isTrainerizeMessageClientCurrent({ eligibility: "active", sourceSnapshot: { rosterPresent: true } })).toBe(true);
    expect(isTrainerizeMessageClientCurrent({ eligibility: "active", sourceSnapshot: { rosterPresent: false } })).toBe(false);
    for (const sourceSnapshot of [null, {}, { rosterPresent: null }, { rosterPresent: "false" }]) {
      expect(isTrainerizeMessageClientCurrent({ eligibility: "active", sourceSnapshot })).toBe(true);
    }
    for (const eligibility of ["paused", "cancelled", "completed", "unknown"]) expect(isTrainerizeMessageClientCurrent({ eligibility, sourceSnapshot: { rosterPresent: true } })).toBe(false);
  });
});

describe("provider detail is never inferred from webhook content", () => {
  it("quarantines unknown response shapes, sender/identity mismatch and unproven directness without retaining body", () => {
    const expected = validateTrainerizeMessageEvent(event(), groupId)!;
    for (const raw of [null, [], event(), { ...event().data },
      { id: 200, threadID: 300, fromUser: { userID: 401 }, body: "MUST NOT RETAIN" },
      { id: 200, threadID: 300, fromUser: { userID: 400 }, type: "text", mainThread: true, body: "MUST NOT RETAIN" },
      { id: 200, threadID: 300, fromUser: { userID: 400 }, type: "attachment", body: "MUST NOT RETAIN" },
      { id: 200, threadID: 300, fromUser: { userID: 400 }, type: "text", groupID: "other", body: "MUST NOT RETAIN" },
    ]) {
      const decision = verifyTrainerizeMessageDetail(raw, expected);
      expect(decision.status).not.toBe("processed"); expect(JSON.stringify(decision)).not.toContain("MUST NOT RETAIN");
    }
  });
});
