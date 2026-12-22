import { COOKIE_NAME, TEAM_SESSION_MS } from "@shared/const";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Express, Request, Response } from "express";
import * as db from "../db";
import {
  TEAM_PASSCODE_EMAIL,
  TEAM_PASSCODE_NAME,
  TEAM_PASSCODE_OPEN_ID,
  ensureTeamPasscodeMembership,
} from "../retention/access";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";
import { sdk } from "./sdk";

const MAX_PASSCODE_LENGTH = 256;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 8;

type FailureWindow = { count: number; resetAt: number };

const failedAttempts = new Map<string, FailureWindow>();

export function configuredTeamPasscode(value = ENV.teamPasscode): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/** Hash both sides so length differences do not leak through the compare. */
export function passcodesMatch(provided: string, expected: string): boolean {
  const left = createHash("sha256").update(provided, "utf8").digest();
  const right = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(left, right);
}

export function resetPasscodeRateLimitForTests() {
  failedAttempts.clear();
}

function clientKey(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function currentWindow(key: string, now = Date.now()): FailureWindow | null {
  const entry = failedAttempts.get(key);
  if (!entry) return null;
  if (entry.resetAt <= now) {
    failedAttempts.delete(key);
    return null;
  }
  return entry;
}

function isRateLimited(key: string): boolean {
  const entry = currentWindow(key);
  return Boolean(entry && entry.count >= RATE_LIMIT_MAX_FAILURES);
}

function recordFailure(key: string) {
  const now = Date.now();
  const entry = currentWindow(key, now);
  if (!entry) {
    failedAttempts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

function readSubmittedPasscode(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const value = (body as { passcode?: unknown }).passcode;
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > MAX_PASSCODE_LENGTH) return null;
  return value;
}

async function createTeamSessionUser() {
  await db.upsertUser({
    openId: TEAM_PASSCODE_OPEN_ID,
    name: TEAM_PASSCODE_NAME,
    email: TEAM_PASSCODE_EMAIL,
    loginMethod: "passcode",
    lastSignedIn: new Date(),
  });
  const user = await db.getUserByOpenId(TEAM_PASSCODE_OPEN_ID);
  if (!user) throw new Error("Team session user was not stored");
  await ensureTeamPasscodeMembership(user);
  return user;
}

export async function handlePasscodeLogin(req: Request, res: Response) {
  const expected = configuredTeamPasscode();
  if (!expected) {
    res.status(503).json({ error: "Team passcode sign-in is not configured" });
    return;
  }

  const key = clientKey(req);
  if (isRateLimited(key)) {
    res.status(429).json({ error: "Too many sign-in attempts. Try again later." });
    return;
  }

  const submitted = readSubmittedPasscode(req.body);
  if (!submitted || !passcodesMatch(submitted, expected)) {
    recordFailure(key);
    res.status(401).json({ error: "That passcode is not correct" });
    return;
  }

  if (!ENV.cookieSecret) {
    res.status(503).json({ error: "Sign-in is not configured" });
    return;
  }

  try {
    const user = await createTeamSessionUser();
    const sessionToken = await sdk.createSessionToken(user.openId, {
      name: user.name || TEAM_PASSCODE_NAME,
      expiresInMs: TEAM_SESSION_MS,
    });
    failedAttempts.delete(key);
    res.cookie(COOKIE_NAME, sessionToken, {
      ...getSessionCookieOptions(req),
      maxAge: TEAM_SESSION_MS,
    });
    res.status(200).json({ success: true });
  } catch (error) {
    console.error("[Auth] Team passcode sign-in failed", error instanceof Error ? error.message : "unknown error");
    res.status(503).json({ error: "Sign-in is temporarily unavailable" });
  }
}

export function registerPasscodeRoutes(app: Express) {
  app.post("/api/auth/passcode", (req, res) => {
    void handlePasscodeLogin(req, res);
  });
}
