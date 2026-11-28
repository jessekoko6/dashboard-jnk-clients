import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import { sessionCookieAttributes } from "../shared/access";
import { env } from "./env";

const SESSION_COOKIE = "jnk_session";
const STATE_COOKIE = "jnk_oauth_state";

type SessionPayload = { openId: string; exp: number };

function sign(body: string): string {
  return createHmac("sha256", env.sessionSecret).update(body).digest("base64url");
}

function seal(payload: unknown): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

function open<T>(token: string | undefined): T | null {
  if (!token) return null;
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expected = sign(body);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    cookies[key] = decodeURIComponent(value);
  }
  return cookies;
}

function writeCookie(res: Response, name: string, value: string, maxAge: number) {
  const attributes = sessionCookieAttributes(env.appUrl, env.production);
  const pieces = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${attributes.path}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (attributes.secure) pieces.push("Secure");
  res.append("Set-Cookie", pieces.join("; "));
}

export function readSession(cookieHeader: string | undefined): SessionPayload | null {
  const payload = open<SessionPayload>(parseCookies(cookieHeader)[SESSION_COOKIE]);
  if (!payload?.openId || payload.exp < Date.now()) return null;
  return payload;
}

export function writeSession(res: Response, openId: string) {
  const token = seal({ openId, exp: Date.now() + sessionCookieAttributes(env.appUrl, env.production).maxAge * 1000 });
  writeCookie(res, SESSION_COOKIE, token, sessionCookieAttributes(env.appUrl, env.production).maxAge);
}

export function clearSession(res: Response) {
  writeCookie(res, SESSION_COOKIE, "", 0);
}

export function issueOauthState(res: Response): string {
  const state = randomBytes(24).toString("base64url");
  writeCookie(res, STATE_COOKIE, seal({ state, exp: Date.now() + 10 * 60 * 1000 }), 600);
  return state;
}

export function consumeOauthState(cookieHeader: string | undefined, state: string | undefined): boolean {
  const payload = open<{ state: string; exp: number }>(parseCookies(cookieHeader)[STATE_COOKIE]);
  if (!payload || payload.exp < Date.now() || !state) return false;
  return secretsEqual(payload.state, state);
}

export function clearOauthState(res: Response) {
  writeCookie(res, STATE_COOKIE, "", 0);
}

function secretsEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function headerMap(headers: Record<string, string | string[] | undefined>): Record<string, string | undefined> {
  const mapped: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    mapped[key.toLowerCase()] = Array.isArray(value) ? value[0] : value;
  }
  return mapped;
}
