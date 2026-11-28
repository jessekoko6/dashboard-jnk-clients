import express, { type Express, type Request, type Response, type NextFunction } from "express";
import { and, asc, desc, eq, gt, isNull, lt, lte, or, sql, type SQLWrapper } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import type { TrainerizeMessageInbox, TrainerizeMessageSetup, TrainerizeMessageWorkerResult } from "@shared/trainerizeMessages";
import {
  retentionTrainerizeMessageKeys as keys,
  retentionTrainerizeMessageReceipts as receipts,
  retentionTrainerizeMessageTexts as texts,
  retentionClients as clients,
  retentionClientSourceIds as sourceIds,
} from "../../drizzle/schema";
import { ENV } from "../_core/env";
import type { LiveAccess } from "./access";
import {
  authenticateTrainerizeMessageKey,
  configuredTrainerizeMessageGroup,
  requireTrainerizeMessageHeadCoach,
  trainerizeMessageDb,
  type TrainerizeMessageAuth,
  type TrainerizeMessageDatabase,
} from "./trainerizeMessageKeys";
import { setSourceHealth } from "./service";
export { importTrainerizeMessageKey, revokeTrainerizeMessageKey } from "./trainerizeMessageKeys";

export const TRAINERIZE_MESSAGE_RECEIVER_PATH = "/api/integrations/trainerize/messages";
export const TRAINERIZE_MESSAGE_LIMITS = {
  bodyBytes: 32 * 1024, maxReads: 10, maxMessages: 5, concurrency: 2, readTimeoutMs: 8_000,
  maxAttempts: 4, leaseMs: 60_000, maxTextBytes: 32 * 1024, responseBytes: 128 * 1024,
} as const;
const SOURCE = "trainerize_messages";
const COVERAGE = "Only successfully verified incoming client-authored direct text received after receiver setup is shown. No historical backfill, complete conversation coverage, or coach-reply coverage is claimed.";
type Receipt = typeof receipts.$inferSelect;
export type TrainerizeMessageMetadata = { groupId: string; messageId: string; threadId: string; senderId: string; recipientId: string };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** JSON IDs must be actual positive safe integers, never strings/coerced decimals. */
export function isPositiveTrainerizeMessageId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function groupMatches(value: unknown, groupId: string): boolean {
  return (typeof value === "string" && value === groupId) ||
    (isPositiveTrainerizeMessageId(value) && String(value) === groupId);
}

function suppliedGroupsMatch(objects: Array<Record<string, unknown> | null>, groupId: string): boolean {
  return objects.every(object => !object || ["groupID", "groupId", "GroupID"].every(key =>
    !Object.prototype.hasOwnProperty.call(object, key) || groupMatches(object[key], groupId)
  ));
}

/** Extra event metadata is allowed but never returned for persistence. */
export function validateTrainerizeMessageEvent(raw: unknown, groupId: string): TrainerizeMessageMetadata | null {
  const envelope = record(raw);
  if (!envelope) return null;
  const hasEventType = Object.prototype.hasOwnProperty.call(envelope, "eventType");
  const hasType = Object.prototype.hasOwnProperty.call(envelope, "type");
  if ((!hasEventType && !hasType) ||
      (hasEventType && envelope.eventType !== "msg.received") ||
      (hasType && envelope.type !== "msg.received")) return null;
  const data = record(envelope.data);
  const sender = record(data?.fromUser);
  if (!data || !sender || !isPositiveTrainerizeMessageId(data.messageID) ||
      !isPositiveTrainerizeMessageId(data.threadID) || !isPositiveTrainerizeMessageId(sender.userID) ||
      !isPositiveTrainerizeMessageId(data.userID) || data.userID === sender.userID ||
      !suppliedGroupsMatch([envelope, data], groupId)) return null;
  // data.userID is not assumed to be the actual sender; fromUser.userID is.
  return { groupId, messageId: String(data.messageID), threadId: String(data.threadID), senderId: String(sender.userID), recipientId: String(data.userID) };
}

export type TrainerizeMessageReceiptDependencies = {
  authenticate: (header: string | undefined) => Promise<TrainerizeMessageAuth | null>;
  enqueue: (auth: TrainerizeMessageAuth, metadata: TrainerizeMessageMetadata, at: Date) => Promise<boolean>;
  now: () => Date;
};

const TRAINERIZE_RECEIPT_DEADLINE_MS = 450;
const TRAINERIZE_RECEIPT_MAX_IN_FLIGHT = 8;
let trainerizeReceiptOperations = 0;

class TrainerizeMessageBodyError extends Error {
  constructor(readonly status: 400 | 413) { super("Invalid request body."); }
}

/** One application-handler budget, not a cold-start/network delivery guarantee. */
export async function handleTrainerizeMessageReceipt(
  input: { header: string | undefined; body: (signal: AbortSignal) => unknown | Promise<unknown>; signal?: AbortSignal },
  deps: TrainerizeMessageReceiptDependencies,
): Promise<{ status: number; body: { ok: boolean } }> {
  const reply = (status: number) => ({ status, body: { ok: status === 200 } });
  if (trainerizeReceiptOperations >= TRAINERIZE_RECEIPT_MAX_IN_FLIGHT) return reply(503);
  trainerizeReceiptOperations++;
  const controller = new AbortController();
  const deadline = performance.now() + TRAINERIZE_RECEIPT_DEADLINE_MS;
  return new Promise(resolve => {
    let finished = false;
    const onAbort = () => finish(503);
    const finish = (status: number) => {
      if (finished) return;
      const finalStatus = performance.now() >= deadline || input.signal?.aborted ? 503 : status;
      finished = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      controller.abort();
      resolve(reply(finalStatus));
    };
    const active = () => !finished && performance.now() < deadline && !input.signal?.aborted;
    // Starts before authentication AND the route-local body parser, not per phase.
    const timer = setTimeout(() => finish(503), TRAINERIZE_RECEIPT_DEADLINE_MS);
    input.signal?.addEventListener("abort", onAbort, { once: true });
    void (async () => {
      try {
        if (!active()) { finish(503); return; }
        const auth = await deps.authenticate(input.header);
        if (!active()) { finish(503); return; }
        if (!auth) { finish(401); return; }
        const body = await input.body(controller.signal);
        if (!active()) { finish(503); return; }
        let serialized: string | undefined;
        try { serialized = JSON.stringify(body); } catch { finish(400); return; }
        if (serialized === undefined) { finish(400); return; }
        if (Buffer.byteLength(serialized, "utf8") > TRAINERIZE_MESSAGE_LIMITS.bodyBytes) { finish(413); return; }
        const metadata = validateTrainerizeMessageEvent(body, auth.groupId);
        if (!metadata) { finish(400); return; }
        if (!active()) { finish(503); return; }
        // Only a settled durable write may be acknowledged. A late commit still
        // uses the existing unique group/message upsert; DB work is not cancellable.
        const at = deps.now();
        if (!active()) { finish(503); return; }
        const queued = await deps.enqueue(auth, metadata, at);
        if (!active()) { finish(503); return; }
        finish(queued ? 200 : 401);
      } catch (error) {
        finish(active() && error instanceof TrainerizeMessageBodyError ? error.status : 503);
      } finally {
        // Do NOT release capacity merely because the watchdog returned a response.
        trainerizeReceiptOperations--;
      }
    })();
  });
}

async function enqueueTrainerizeMessage(auth: TrainerizeMessageAuth, metadata: TrainerizeMessageMetadata, at: Date): Promise<boolean> {
  const db = await trainerizeMessageDb();
  return db.transaction(async tx => {
    // Key row locking linearizes enqueue with revocation. Auth alone is not a
    // capability that remains valid after the Head Coach revokes its key.
    const active = await tx.select({ id: keys.id }).from(keys).where(and(
      eq(keys.id, auth.keyId), eq(keys.groupId, auth.groupId), eq(keys.activeGroupId, auth.groupId), isNull(keys.revokedAt),
    )).limit(1).for("update");
    if (!active[0] || metadata.groupId !== auth.groupId) return false;
    // A no-op upsert preserves the original key/sender/thread/receivedAt on retry.
    await tx.insert(receipts).values({
      id: randomUUID(), ...metadata, keyId: auth.keyId, receivedAt: at, nextAttemptAt: at,
    }).onDuplicateKeyUpdate({ set: { id: sql`${receipts.id}` } });
    await tx.update(keys).set({ lastAuthenticatedAt: at }).where(eq(keys.id, auth.keyId));
    return true;
  });
}

function privateHeaders(res: Response): void {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

/** Mount before the global parser; authentication precedes the strict small parser. */
export function registerTrainerizeMessageRoutes(app: Express, deps: TrainerizeMessageReceiptDependencies = {
  authenticate: authenticateTrainerizeMessageKey, enqueue: enqueueTrainerizeMessage, now: () => new Date(),
}): void {
  const parse = express.json({ limit: TRAINERIZE_MESSAGE_LIMITS.bodyBytes, strict: true });
  app.post(TRAINERIZE_MESSAGE_RECEIVER_PATH,
    async (req: Request, res: Response) => {
      privateHeaders(res);
      const disconnected = new AbortController();
      const onClose = () => disconnected.abort();
      res.once("close", onClose);
      try {
        const result = await handleTrainerizeMessageReceipt({
          header: req.get("TR-SecretKey"), signal: disconnected.signal,
          body: signal => new Promise((resolve, reject) => {
            if (signal.aborted || res.writableEnded || res.destroyed) { reject(new Error("Request unavailable.")); return; }
            if (Number(req.get("Content-Length")) > TRAINERIZE_MESSAGE_LIMITS.bodyBytes) {
              reject(new TrainerizeMessageBodyError(413)); return;
            }
            const onAbort = () => reject(new Error("Request unavailable."));
            signal.addEventListener("abort", onAbort, { once: true });
            const parsed: NextFunction = error => {
              signal.removeEventListener("abort", onAbort);
              // Never advance Express or respond after the shared deadline/close.
              if (signal.aborted || res.writableEnded || res.destroyed) return;
              if (error) {
                const tooLarge = (error as { type?: unknown } | null)?.type === "entity.too.large";
                reject(new TrainerizeMessageBodyError(tooLarge ? 413 : 400));
              } else resolve(req.body);
            };
            parse(req, res, parsed);
          }),
        }, deps);
        if (!res.writableEnded && !res.destroyed) {
          // Do not keep an incomplete timed-out upload alive after the response.
          if (!req.complete) res.setHeader("Connection", "close");
          res.status(result.status).json(result.body);
        }
      } finally { res.removeListener("close", onClose); }
    },
  );
}

export function isTrainerizeMessageClientCurrent(client: { eligibility: string; sourceSnapshot: unknown }): boolean {
  // GHL's complete roster import writes rosterPresent. Explicit false/inactive
  // always excludes; absent legacy markers are not invented as a deactivation.
  return client.eligibility === "active" && record(client.sourceSnapshot)?.rosterPresent !== false;
}

/** Compare JSON type/text, not JSON booleans against MySQL numeric booleans. */
export function trainerizeMessageRosterPresenceFilter(snapshot: SQLWrapper = clients.sourceSnapshot) {
  // Match the worker exactly: only a JSON boolean false indicates roster removal.
  // SQL NULL, JSON null and absent legacy markers must not invent deactivation.
  return sql`not coalesce(
    json_type(json_extract(${snapshot}, '$.rosterPresent')) = 'BOOLEAN'
    and json_unquote(json_extract(${snapshot}, '$.rosterPresent')) = 'false',
    false
  )`;
}

export function trainerizeMessageOwnerName(snapshot: unknown): string {
  const value = record(snapshot);
  return value?.sourceOwnerKind === "contact_owner" && typeof value.sourceOwnerLabel === "string" && value.sourceOwnerLabel.trim()
    ? value.sourceOwnerLabel.trim() : "Unassigned · Head Coach review";
}

export type TrainerizeVerifiedMessage = { text: string; messageAt: Date | null };
export type TrainerizeMessageDetailDecision =
  | { status: "processed"; message: TrainerizeVerifiedMessage }
  | { status: "needs_review" | "ignored" };

/**
 * Decode transport entities exactly once, never interpret markup. Unknown named
 * entities remain literal text. In particular, literal client '<...>' survives;
 * the browser must render this value only as escaped plain text, never HTML.
 */
export function decodeTrainerizeMessageText(value: string): string {
  const named: Record<string, string> = { amp: "&", AMP: "&", lt: "<", LT: "<", gt: ">", GT: ">", quot: '"', QUOT: '"', apos: "'", nbsp: "\u00a0" };
  return value.replace(/&(#(?:x[0-9a-f]+|X[0-9A-F]+)|#[0-9]+|amp|AMP|lt|LT|gt|GT|quot|QUOT|apos|nbsp);/g, (entity, code: string) => {
    if (code[0] !== "#") return named[code] ?? entity;
    const point = code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
    return Number.isSafeInteger(point) && point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : entity;
  });
}

function providerMessageAt(raw: unknown): Date | null {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return null;
  const iso = `${raw.replace(" ", "T")}.000Z`;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString() === iso && date.getUTCFullYear() >= 1970 && date.getUTCFullYear() <= 2100 ? date : null;
}

/** Official /getThreads example allows a single extra array nesting level. */
function documentedThreadRows(raw: unknown): Record<string, unknown>[] | null {
  const response = record(raw);
  if (!response || !Array.isArray(response.threads) || response.threads.length > 100) return null;
  const flattened: Record<string, unknown>[] = [];
  for (const item of response.threads) {
    const items = Array.isArray(item) ? item : [item];
    if (items.length > 100) return null;
    for (const candidate of items) {
      const row = record(candidate);
      if (!row || flattened.length >= 100) return null;
      flattened.push(row);
    }
  }
  return flattened;
}

/**
 * Verified official /message/get uses sender.id and sender.type, not webhook
 * fromUser. It documents no threadID/directness field. The separate documented
 * /getThreads read in the actual event recipient's context must prove exactly
 * one counterpart, matching this sender, for this exact actual thread ID.
 * mainThread alone is NEVER direct-message proof. No provider payload is stored.
 */
export function verifyTrainerizeMessageDetail(raw: unknown, expected: TrainerizeMessageMetadata, threadList?: unknown): TrainerizeMessageDetailDecision {
  const value = record(raw);
  if (!value || !suppliedGroupsMatch([value], expected.groupId)) return { status: "needs_review" };
  const sender = record(value.sender);
  if (!isPositiveTrainerizeMessageId(value.messageID) || String(value.messageID) !== expected.messageId ||
      !sender || !isPositiveTrainerizeMessageId(sender.id) || String(sender.id) !== expected.senderId ||
      expected.recipientId === expected.senderId ||
      (Object.prototype.hasOwnProperty.call(value, "threadID") &&
        (!isPositiveTrainerizeMessageId(value.threadID) || String(value.threadID) !== expected.threadId))) return { status: "needs_review" };
  if (sender.type === "trainer" || value.type === "file" || value.type === "appear" || value.source === "activity" ||
      (value.attachment !== undefined && value.attachment !== null)) return { status: "ignored" };
  if (sender.type !== "client" || value.type !== "text" || value.source !== "user" ||
      typeof value.body !== "string" || !value.body.trim() ||
      Buffer.byteLength(value.body, "utf8") > TRAINERIZE_MESSAGE_LIMITS.maxTextBytes) return { status: "needs_review" };
  const response = record(threadList);
  const threads = documentedThreadRows(threadList);
  if (!threads || !suppliedGroupsMatch([response], expected.groupId)) return { status: "needs_review" };
  const matching = threads.filter(thread => isPositiveTrainerizeMessageId(thread.threadID) && String(thread.threadID) === expected.threadId);
  if (matching.length !== 1) return { status: "needs_review" };
  const thread = matching[0];
  if (!suppliedGroupsMatch([thread], expected.groupId) ||
      (thread.threadType !== "mainThread" && thread.threadType !== "otherThread") || !Array.isArray(thread.ccUsers)) return { status: "needs_review" };
  if (thread.ccUsers.length > 1) return { status: "ignored" };
  const counterpart = record(thread.ccUsers[0]);
  if (thread.ccUsers.length !== 1 || !counterpart || !isPositiveTrainerizeMessageId(counterpart.userID) ||
      String(counterpart.userID) !== expected.senderId) return { status: "needs_review" };
  const text = decodeTrainerizeMessageText(value.body);
  if (!text.trim() || Buffer.byteLength(text, "utf8") > TRAINERIZE_MESSAGE_LIMITS.maxTextBytes) return { status: "needs_review" };
  return { status: "processed", message: { text, messageAt: providerMessageAt(value.sentTime) } };
}

export type TrainerizeMessageClaim = Receipt & { leaseToken: string };
type ClientMatch = { id: string; eligibility: string; sourceSnapshot: unknown };
export type TrainerizeMessageWorkerStore = {
  hasActiveKey: () => Promise<boolean>;
  due: (now: Date, limit: number) => Promise<Receipt[]>;
  claim: (row: Receipt, now: Date, token: string) => Promise<TrainerizeMessageClaim | null>;
  keyActive: (row: TrainerizeMessageClaim) => Promise<boolean>;
  resolveClient: (senderId: string) => Promise<ClientMatch | null>;
  finish: (row: TrainerizeMessageClaim, status: "processed" | "ignored" | "needs_review", now: Date,
    content?: { clientId: string; text: string; messageAt: Date | null }) => Promise<boolean>;
  retry: (row: TrainerizeMessageClaim, now: Date) => Promise<boolean>;
};
export type TrainerizeMessageWorkerDependencies = {
  configured: () => boolean;
  store: TrainerizeMessageWorkerStore;
  read: (messageId: number) => Promise<unknown>;
  readThreads: (recipientId: number) => Promise<unknown>;
  verify: typeof verifyTrainerizeMessageDetail;
  now: () => Date;
  leaseId: () => string;
};

export function trainerizeMessageRetryAt(attempt: number, now: Date): Date {
  const delays = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
  return new Date(now.getTime() + delays[Math.min(Math.max(attempt - 1, 0), 3)]);
}

export function trainerizeMessageReceiptIsDue(row: Pick<Receipt, "status" | "attemptCount" | "nextAttemptAt" | "leaseExpiresAt">, now: Date): boolean {
  return row.attemptCount < TRAINERIZE_MESSAGE_LIMITS.maxAttempts && (
    ((row.status === "queued" || row.status === "retry") && row.nextAttemptAt.getTime() <= now.getTime()) ||
    (row.status === "processing" && row.leaseExpiresAt !== null && row.leaseExpiresAt.getTime() <= now.getTime())
  );
}

/** No timers/loops are scheduled here; parent owns the native five-minute callback. */
export async function runTrainerizeMessageWorker(deps: TrainerizeMessageWorkerDependencies): Promise<TrainerizeMessageWorkerResult> {
  const result: TrainerizeMessageWorkerResult = { status: "healthy", attempted: 0, processed: 0, ignored: 0, review: 0, failed: 0 };
  try {
    if (!deps.configured() || !await deps.store.hasActiveKey()) return { ...result, status: "awaiting_setup" };
    const due = (await deps.store.due(deps.now(), TRAINERIZE_MESSAGE_LIMITS.maxMessages)).slice(0, TRAINERIZE_MESSAGE_LIMITS.maxMessages);
    let index = 0;
    const lane = async () => {
      for (;;) {
        const candidate = due[index++];
        if (!candidate) return;
        let row: TrainerizeMessageClaim | null = null;
        try {
          row = await deps.store.claim(candidate, deps.now(), deps.leaseId());
          if (!row) continue;
          if (!await deps.store.keyActive(row)) {
            if (await deps.store.finish(row, "ignored", deps.now())) result.ignored++;
            continue;
          }
          const client = await deps.store.resolveClient(row.senderId);
          if (!client || !isTrainerizeMessageClientCurrent(client)) {
            if (await deps.store.finish(row, "ignored", deps.now())) result.ignored++;
            continue;
          }
          // Recheck immediately before the provider read (no read for queued revoked keys).
          if (!await deps.store.keyActive(row)) {
            if (await deps.store.finish(row, "ignored", deps.now())) result.ignored++;
            continue;
          }
          result.attempted++;
          const raw = await deps.read(Number(row.messageId));
          if (!await deps.store.keyActive(row)) {
            if (await deps.store.finish(row, "ignored", deps.now())) result.ignored++;
            continue;
          }
          result.attempted++;
          const threadList = await deps.readThreads(Number(row.recipientId));
          const decision = deps.verify(raw, row, threadList);
          if (decision.status !== "processed") {
            if (await deps.store.finish(row, decision.status, deps.now())) {
              if (decision.status === "ignored") result.ignored++; else result.review++;
            }
            continue;
          }
          // Eligibility/identity may have changed while the provider was read.
          const current = await deps.store.resolveClient(row.senderId);
          if (!current || current.id !== client.id || !isTrainerizeMessageClientCurrent(current)) {
            if (await deps.store.finish(row, "ignored", deps.now())) result.ignored++;
            continue;
          }
          if (await deps.store.finish(row, "processed", deps.now(), { clientId: client.id, ...decision.message })) result.processed++;
        } catch {
          result.failed++;
          result.status = "error";
          if (row) {
            try { await deps.store.retry(row, deps.now()); } catch { /* Generic aggregate failure only. */ }
          }
        }
      }
    };
    await Promise.all(Array.from({ length: TRAINERIZE_MESSAGE_LIMITS.concurrency }, lane));
  } catch { result.status = "error"; result.failed++; }
  return result;
}

function dueCondition(now: Date) {
  return and(lt(receipts.attemptCount, TRAINERIZE_MESSAGE_LIMITS.maxAttempts), or(
    and(or(eq(receipts.status, "queued"), eq(receipts.status, "retry")), lte(receipts.nextAttemptAt, now)),
    and(eq(receipts.status, "processing"), lte(receipts.leaseExpiresAt, now)),
  ));
}

function keyCondition(row: Pick<Receipt, "keyId" | "groupId">) {
  return and(eq(keys.id, row.keyId), eq(keys.groupId, row.groupId), eq(keys.activeGroupId, row.groupId), isNull(keys.revokedAt));
}

function leaseCondition(row: TrainerizeMessageClaim, now: Date) {
  return and(eq(receipts.id, row.id), eq(receipts.status, "processing"),
    eq(receipts.leaseToken, row.leaseToken), gt(receipts.leaseExpiresAt, now));
}

export function createTrainerizeMessageWorkerStore(db: TrainerizeMessageDatabase, groupId: string): TrainerizeMessageWorkerStore {
  return {
    async hasActiveKey() {
      return Boolean((await db.select({ id: keys.id }).from(keys).where(and(eq(keys.activeGroupId, groupId), eq(keys.groupId, groupId), isNull(keys.revokedAt))).limit(1))[0]);
    },
    async due(now, limit) {
      // A crash on the final attempt must not strand processing forever.
      await db.update(receipts).set({ status: "failed", processedAt: now, leaseToken: null, leaseExpiresAt: null })
        .where(and(eq(receipts.groupId, groupId), eq(receipts.status, "processing"),
          sql`${receipts.attemptCount} >= ${TRAINERIZE_MESSAGE_LIMITS.maxAttempts}`, lte(receipts.leaseExpiresAt, now)));
      return db.select().from(receipts).where(and(eq(receipts.groupId, groupId), dueCondition(now)))
        .orderBy(asc(receipts.receivedAt), asc(receipts.id)).limit(Math.min(limit, TRAINERIZE_MESSAGE_LIMITS.maxReads));
    },
    async claim(row, now, token) {
      return db.transaction(async tx => {
        const active = await tx.select({ id: keys.id }).from(keys).where(keyCondition(row)).limit(1).for("update");
        if (!active[0]) {
          await tx.update(receipts).set({ status: "ignored", processedAt: now, leaseToken: null, leaseExpiresAt: null })
            .where(and(eq(receipts.id, row.id), dueCondition(now)));
          return null;
        }
        const leaseExpiresAt = new Date(now.getTime() + TRAINERIZE_MESSAGE_LIMITS.leaseMs);
        const result = await tx.update(receipts).set({ status: "processing", leaseToken: token, leaseExpiresAt, attemptCount: row.attemptCount + 1 })
          .where(and(eq(receipts.id, row.id), eq(receipts.groupId, groupId), eq(receipts.attemptCount, row.attemptCount), dueCondition(now)));
        return result[0].affectedRows === 1 ? { ...row, status: "processing" as const, attemptCount: row.attemptCount + 1, leaseToken: token, leaseExpiresAt } : null;
      });
    },
    async keyActive(row) {
      return Boolean((await db.select({ id: keys.id }).from(keys).where(keyCondition(row)).limit(1))[0]);
    },
    async resolveClient(senderId) {
      const rows = await db.select({ id: clients.id, eligibility: clients.eligibility, sourceSnapshot: clients.sourceSnapshot })
        .from(sourceIds).innerJoin(clients, eq(clients.id, sourceIds.clientId))
        .where(and(eq(sourceIds.source, "trainerize"), eq(sourceIds.externalId, senderId))).limit(2);
      return rows.length === 1 && isTrainerizeMessageClientCurrent(rows[0]) ? rows[0] : null;
    },
    async finish(row, status, now, content) {
      return db.transaction(async tx => {
        const active = await tx.select({ id: keys.id }).from(keys).where(keyCondition(row)).limit(1).for("update");
        const finalStatus = active[0] ? status : "ignored";
        const update = await tx.update(receipts).set({ status: finalStatus, processedAt: now, leaseToken: null, leaseExpiresAt: null })
          .where(leaseCondition(row, now));
        if (update[0].affectedRows !== 1) return false;
        if (finalStatus === "processed" && content) {
          // Resolve the exact trusted mapping and current client once more inside
          // the final transaction. Never persist from webhook text or identity names.
          const current = await tx.select({ id: clients.id, eligibility: clients.eligibility, sourceSnapshot: clients.sourceSnapshot })
            .from(sourceIds).innerJoin(clients, eq(clients.id, sourceIds.clientId))
            .where(and(eq(sourceIds.source, "trainerize"), eq(sourceIds.externalId, row.senderId), eq(clients.id, content.clientId)))
            .limit(2).for("update");
          if (current.length !== 1 || !isTrainerizeMessageClientCurrent(current[0])) {
            await tx.update(receipts).set({ status: "ignored" }).where(eq(receipts.id, row.id));
            return false;
          }
          await tx.insert(texts).values({ receiptId: row.id, ...content });
        }
        return finalStatus === status;
      });
    },
    async retry(row, now) {
      const result = await db.update(receipts).set({
        status: row.attemptCount >= TRAINERIZE_MESSAGE_LIMITS.maxAttempts ? "failed" : "retry",
        nextAttemptAt: trainerizeMessageRetryAt(row.attemptCount, now),
        processedAt: row.attemptCount >= TRAINERIZE_MESSAGE_LIMITS.maxAttempts ? now : null,
        leaseToken: null, leaseExpiresAt: null,
      }).where(leaseCondition(row, now));
      return result[0].affectedRows === 1;
    },
  };
}

/** Exactly these documented read-only endpoints; never send/reply/get message history. */
async function trainerizeMessagePost(path: "/message/get" | "/message/getThreads", payload: Record<string, unknown>): Promise<unknown> {
  if (!ENV.trainerizeApiToken || !configuredTrainerizeMessageGroup()) throw new Error("Message detail unavailable.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TRAINERIZE_MESSAGE_LIMITS.readTimeoutMs);
  try {
    const credential = Buffer.from(`${ENV.trainerizeGroupId}:${ENV.trainerizeApiToken}`, "utf8").toString("base64");
    const response = await fetch(`https://api.trainerize.com/v03${path}`, {
      method: "POST", redirect: "error", headers: {
        authorization: `Basic ${credential}`, "content-type": "application/json", accept: "application/json",
      }, body: JSON.stringify(payload), signal: controller.signal,
    });
    if (!response.ok || !response.body) throw new Error("Message detail unavailable.");
    // Bound response memory as well as request count; never log response data.
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > TRAINERIZE_MESSAGE_LIMITS.responseBytes) { await reader.cancel(); throw new Error("Message detail unavailable."); }
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch { throw new Error("Message detail unavailable."); }
  finally { clearTimeout(timer); }
}

export async function readTrainerizeMessageDetail(messageId: number): Promise<unknown> {
  if (!isPositiveTrainerizeMessageId(messageId)) throw new Error("Message detail unavailable.");
  return trainerizeMessagePost("/message/get", { messageID: messageId });
}

export async function readTrainerizeMessageThreadList(recipientId: number): Promise<unknown> {
  if (!isPositiveTrainerizeMessageId(recipientId)) throw new Error("Message detail unavailable.");
  // One bounded page only. An absent/older thread is safely needs_review rather
  // than prompting unbounded browsing, guessed IDs or retaining excerpts.
  return trainerizeMessagePost("/message/getThreads", { userID: recipientId, view: "inbox", start: 0, count: 50 });
}

export async function processTrainerizeMessageQueue(): Promise<TrainerizeMessageWorkerResult> {
  const empty: TrainerizeMessageWorkerResult = { status: "awaiting_setup", attempted: 0, processed: 0, ignored: 0, review: 0, failed: 0 };
  try {
    const db = await trainerizeMessageDb();
    const groupId = configuredTrainerizeMessageGroup();
    const result = groupId ? await runTrainerizeMessageWorker({
      configured: () => Boolean(ENV.trainerizeApiToken), store: createTrainerizeMessageWorkerStore(db, groupId),
      read: readTrainerizeMessageDetail, readThreads: readTrainerizeMessageThreadList,
      verify: verifyTrainerizeMessageDetail, now: () => new Date(), leaseId: randomUUID,
    }) : empty;
    await setSourceHealth(db, SOURCE, result.status, result.status === "awaiting_setup"
      ? "Message receiver awaits dedicated key and protected Trainerize setup. No historical messages were read."
      : "Bounded incoming-message metadata processing only. Only independently verified direct text can appear in the private Head Coach inbox; no client action is created.",
      result.status === "healthy" ? { lastSuccessAt: new Date(), lastError: null } :
      result.status === "error" ? { lastError: "Message processing is temporarily unavailable." } : {});
    return result;
  } catch { return { ...empty, status: "error", failed: 1 }; }
}

export async function trainerizeMessageSetup(access: LiveAccess): Promise<TrainerizeMessageSetup> {
  requireTrainerizeMessageHeadCoach(access);
  try {
    const db = await trainerizeMessageDb();
    const groupId = configuredTrainerizeMessageGroup();
    const key = groupId ? (await db.select({ id: keys.id, issuedAt: keys.issuedAt, lastAuthenticatedAt: keys.lastAuthenticatedAt })
      .from(keys).where(and(eq(keys.activeGroupId, groupId), eq(keys.groupId, groupId), isNull(keys.revokedAt))).limit(1))[0] : undefined;
    const grouped = groupId ? await db.select({ status: receipts.status, count: sql<number>`count(*)` }).from(receipts)
      .where(eq(receipts.groupId, groupId)).groupBy(receipts.status) : [];
    const statuses = new Map(grouped.map(row => [row.status, Number(row.count)]));
    const counts = {
      queued: (statuses.get("queued") ?? 0) + (statuses.get("processing") ?? 0) + (statuses.get("retry") ?? 0),
      processed: statuses.get("processed") ?? 0, ignored: statuses.get("ignored") ?? 0,
      review: statuses.get("needs_review") ?? 0, failed: statuses.get("failed") ?? 0,
    };
    const latest = groupId ? (await db.select({ receivedAt: receipts.receivedAt }).from(receipts)
      .where(eq(receipts.groupId, groupId)).orderBy(desc(receipts.receivedAt), desc(receipts.id)).limit(1))[0] : undefined;
    const processed = groupId ? (await db.select({ processedAt: receipts.processedAt }).from(receipts)
      .where(and(eq(receipts.groupId, groupId), eq(receipts.status, "processed"), key ? eq(receipts.keyId, key.id) : undefined))
      .orderBy(desc(receipts.processedAt), desc(receipts.id)).limit(1))[0] : undefined;
    return {
      receiverPath: TRAINERIZE_MESSAGE_RECEIVER_PATH, eventType: "msg.received", headerName: "TR-SecretKey", groupId,
      keyConfigured: Boolean(key), keyId: key?.id ?? null, issuedAt: key?.issuedAt.toISOString() ?? null,
      lastAuthenticatedAt: key?.lastAuthenticatedAt?.toISOString() ?? null,
      lastReceivedAt: latest?.receivedAt.toISOString() ?? null, lastProcessedAt: processed?.processedAt?.toISOString() ?? null,
      state: trainerizeMessageReadiness(Boolean(key), counts, Boolean(processed?.processedAt), Boolean(key?.lastAuthenticatedAt)),
      counts, historicalCoverage: COVERAGE, workerIntervalMinutes: 5,
    };
  } catch { throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Receiver setup is unavailable." }); }
}

export function trainerizeMessageReadiness(keyConfigured: boolean, counts: TrainerizeMessageSetup["counts"], hasProcessedReceipt: boolean, currentKeyAuthenticated = true): TrainerizeMessageSetup["state"] {
  if (!keyConfigured) return "awaiting_key";
  if (!currentKeyAuthenticated) return "awaiting_first_event";
  if (counts.review + counts.failed > 0) return "needs_review";
  if (counts.queued > 0) return "processing";
  if (counts.processed > 0 && hasProcessedReceipt) return "receiving";
  if (counts.ignored > 0) return "received_excluded";
  return "awaiting_first_event";
}

export type TrainerizeMessageCursor = { at: Date; id: string };
export function parseTrainerizeMessageCursor(raw: string | undefined): TrainerizeMessageCursor | null {
  if (raw === undefined) return null;
  try {
    if (typeof raw !== "string" || raw.length > 256 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error();
    const value = record(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    if (!value || Object.keys(value).length !== 2 || typeof value.at !== "string" || typeof value.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)) throw new Error();
    const at = new Date(value.at);
    if (!Number.isFinite(at.getTime()) || at.toISOString() !== value.at || at.getUTCFullYear() < 1970 || at.getUTCFullYear() > 2100) throw new Error();
    return { at, id: value.id };
  } catch { throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid message cursor." }); }
}

export function encodeTrainerizeMessageCursor(row: { receivedAt: Date; id: string }): string {
  return Buffer.from(JSON.stringify({ at: row.receivedAt.toISOString(), id: row.id }), "utf8").toString("base64url");
}

export async function getTrainerizeMessageInbox(access: LiveAccess, input: { cursor?: string; limit?: number } = {}): Promise<TrainerizeMessageInbox> {
  requireTrainerizeMessageHeadCoach(access);
  const cursor = parseTrainerizeMessageCursor(input.cursor);
  const limit = input.limit === undefined ? 25 : input.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid message limit." });
  try {
    const db = await trainerizeMessageDb();
    const groupId = configuredTrainerizeMessageGroup();
    if (!groupId) return { items: [], nextCursor: null, coverage: COVERAGE };
    const rows = await db.select({
      id: receipts.id, receivedAt: receipts.receivedAt, messageAt: texts.messageAt, text: texts.text,
      clientId: clients.id, clientName: clients.displayName, sourceSnapshot: clients.sourceSnapshot,
    }).from(receipts).innerJoin(texts, eq(texts.receiptId, receipts.id)).innerJoin(clients, eq(clients.id, texts.clientId))
      .innerJoin(sourceIds, and(eq(sourceIds.clientId, clients.id), eq(sourceIds.source, "trainerize"), eq(sourceIds.externalId, receipts.senderId)))
      .where(and(eq(receipts.groupId, groupId), eq(receipts.status, "processed"), eq(clients.eligibility, "active"),
        // Parameterized JSON predicate implements the current-roster exclusion
        // before pagination; no post-filter can leave a non-advancing page.
        trainerizeMessageRosterPresenceFilter(),
        cursor ? or(lt(receipts.receivedAt, cursor.at), and(eq(receipts.receivedAt, cursor.at), lt(receipts.id, cursor.id))) : undefined))
      .orderBy(desc(receipts.receivedAt), desc(receipts.id)).limit(limit + 1);
    const page = rows.slice(0, limit);
    return {
      items: page.map(row => ({ id: row.id, clientId: row.clientId, clientName: row.clientName,
        ownerName: trainerizeMessageOwnerName(row.sourceSnapshot), receivedAt: row.receivedAt.toISOString(),
        messageAt: row.messageAt?.toISOString() ?? null, text: row.text })),
      nextCursor: rows.length > limit && page.length ? encodeTrainerizeMessageCursor(page[page.length - 1]) : null,
      coverage: COVERAGE,
    };
  } catch { throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Messages are unavailable." }); }
}
