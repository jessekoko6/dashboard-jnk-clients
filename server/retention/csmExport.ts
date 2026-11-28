import { createHmac } from "node:crypto";
import type { Express, Request, Response } from "express";
import { ENV } from "../_core/env";
import { equalDigest, sha256 } from "./security";
import { CSM_EXPORT_PATH, buildCsmFeed, type CsmReadSnapshot } from "./csmExportContract";

const KEY_SHAPE = /^[A-Za-z0-9_-]{43,128}$/;
const CLIENT_ID_SHAPE = /^[A-Za-z0-9_-]{1,40}$/;
const CURSOR_PART_SHAPE = /^[A-Za-z0-9_-]+$/;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
const WINDOW_MS = 60_000;
const REQUESTS_PER_WINDOW = 30;
const MAX_IN_FLIGHT = 2;

type FeedConfig = { enabled: boolean; readKey: string };
export type CsmPageRequest = { limit: number; afterId: string | null };
export type CsmExportDependencies = {
  config: () => FeedConfig;
  now: () => Date;
  loadPage: (request: CsmPageRequest) => Promise<CsmReadSnapshot>;
};

function cursorTag(payload: string, key: string): string {
  return createHmac("sha256", key).update("jnk-csm-cursor-v1\0").update(payload).digest("base64url");
}

export function encodeCsmCursor(afterId: string, key: string): string {
  if (!CLIENT_ID_SHAPE.test(afterId)) throw new Error("Invalid feed cursor.");
  const payload = Buffer.from(JSON.stringify({ v: 1, after: afterId }), "utf8").toString("base64url");
  return `${payload}.${cursorTag(payload, key)}`;
}

export function decodeCsmCursor(value: string, key: string): string {
  if (value.length > 256) throw new Error("Invalid feed cursor.");
  const parts = value.split(".");
  if (parts.length !== 2 || !parts.every(part => CURSOR_PART_SHAPE.test(part)) || parts[1].length !== 43) {
    throw new Error("Invalid feed cursor.");
  }
  if (!equalDigest(sha256(parts[1]), sha256(cursorTag(parts[0], key)))) throw new Error("Invalid feed cursor.");
  const bytes = Buffer.from(parts[0], "base64url");
  if (bytes.toString("base64url") !== parts[0]) throw new Error("Invalid feed cursor.");
  const parsed: unknown = JSON.parse(bytes.toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid feed cursor.");
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).length !== 2 || record.v !== 1 || typeof record.after !== "string" || !CLIENT_ID_SHAPE.test(record.after)) {
    throw new Error("Invalid feed cursor.");
  }
  return record.after;
}

export function parseCsmPageRequest(query: Request["query"], key: string): CsmPageRequest {
  if (Object.keys(query).some(name => name !== "limit" && name !== "cursor")) throw new Error("Invalid feed request.");
  const rawLimit = query.limit;
  if (rawLimit !== undefined && (typeof rawLimit !== "string" || !/^[1-9][0-9]{0,2}$/.test(rawLimit))) {
    throw new Error("Invalid feed request.");
  }
  const limit = rawLimit === undefined ? DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new Error("Invalid feed request.");
  const cursor = query.cursor;
  if (cursor !== undefined && typeof cursor !== "string") throw new Error("Invalid feed request.");
  return { limit, afterId: cursor === undefined ? null : decodeCsmCursor(cursor, key) };
}

function hasSingleAuthorization(req: Request): boolean {
  let count = 0;
  for (let index = 0; index < (req.rawHeaders?.length ?? 0); index += 2) {
    if (req.rawHeaders[index].toLowerCase() === "authorization") count++;
  }
  return count === 1;
}

function authenticated(req: Request, key: string): boolean {
  if (!hasSingleAuthorization(req)) return false;
  const header = req.headers.authorization;
  if (typeof header !== "string" || header.length > 136 || !header.startsWith("Bearer ")) return false;
  const supplied = header.slice(7);
  return KEY_SHAPE.test(supplied) && equalDigest(sha256(supplied), sha256(key));
}

function failure(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

/** One credential's per-process guard: bounded memory, no client/IP records or DB writes. */
export function createCsmExportHandler(overrides: Partial<CsmExportDependencies> = {}) {
  const dependencies: CsmExportDependencies = {
    config: () => ({ enabled: ENV.csmExportEnabled, readKey: ENV.csmExportReadKey }),
    now: () => new Date(),
    loadPage: async request => {
      // Do not load a database or any application auth path before the gates below.
      const { readCsmPage } = await import("./csmExportRepository");
      return readCsmPage(request);
    },
    ...overrides,
  };
  let inFlight = 0;
  let keyDigest = "";
  let starts: number[] = [];

  return async (req: Request, res: Response): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.vary("Authorization");
    res.vary("Cookie");
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      failure(res, 405, "METHOD_NOT_ALLOWED", "Only GET is allowed.");
      return;
    }
    if (req.path !== CSM_EXPORT_PATH) {
      failure(res, 400, "INVALID_REQUEST", "Invalid feed request.");
      return;
    }
    const config = dependencies.config();
    if (!config.enabled || !KEY_SHAPE.test(config.readKey)) {
      failure(res, 503, "FEED_UNAVAILABLE", "Feed unavailable.");
      return;
    }
    if (!authenticated(req, config.readKey)) {
      failure(res, 401, "UNAUTHORIZED", "Feed authorization required.");
      return;
    }
    let page: CsmPageRequest;
    try {
      page = parseCsmPageRequest(req.query, config.readKey);
    } catch {
      failure(res, 400, "INVALID_REQUEST", "Invalid feed request.");
      return;
    }
    const now = dependencies.now();
    if (!Number.isFinite(now.getTime())) {
      failure(res, 503, "FEED_UNAVAILABLE", "Feed unavailable.");
      return;
    }
    const currentDigest = sha256(config.readKey);
    if (keyDigest !== currentDigest) {
      keyDigest = currentDigest;
      starts = [];
    }
    starts = starts.filter(at => at > now.getTime() - WINDOW_MS && at <= now.getTime());
    if (starts.length >= REQUESTS_PER_WINDOW || inFlight >= MAX_IN_FLIGHT) {
      res.setHeader("Retry-After", "60");
      failure(res, 429, "RATE_LIMITED", "Feed temporarily rate limited.");
      return;
    }
    starts.push(now.getTime());
    inFlight++;
    try {
      const snapshot = await dependencies.loadPage(page);
      if (snapshot.clientRows.length > page.limit + 1) throw new Error("Invalid feed page.");
      // Validate ordering and forward progress, never use the circular scan cursor.
      let previous = page.afterId;
      for (const row of snapshot.clientRows) {
        if (!CLIENT_ID_SHAPE.test(row.clientId) || previous !== null && row.clientId <= previous) {
          throw new Error("Invalid feed page.");
        }
        previous = row.clientId;
      }
      // Recheck the default-off gate/key after the read so local rotation cannot
      // expose a result fetched under a no-longer-current credential.
      const latest = dependencies.config();
      if (!latest.enabled || !KEY_SHAPE.test(latest.readKey) || !equalDigest(sha256(latest.readKey), currentDigest)) {
        failure(res, 503, "FEED_UNAVAILABLE", "Feed unavailable.");
        return;
      }
      const nextCursor = snapshot.clientRows.length > page.limit
        ? encodeCsmCursor(snapshot.clientRows[page.limit - 1].clientId, config.readKey)
        : null;
      const result = buildCsmFeed(snapshot, { limit: page.limit, nextCursor, now });
      res.status(200).json(result);
    } catch {
      // Deliberately do not log exceptions, result rows, config or request headers.
      failure(res, 503, "FEED_UNAVAILABLE", "Feed unavailable.");
    } finally {
      inFlight--;
    }
  };
}

export function registerCsmExportRoutes(app: Express): void {
  // Register before parsers/tRPC/OAuth: no writes, staff grants or body capture.
  app.all(CSM_EXPORT_PATH, createCsmExportHandler());
}
