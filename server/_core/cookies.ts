import type { CookieOptions, Request } from "express";
import { ENV } from "./env";

export function getSessionCookieOptions(req: Request): CookieOptions {
  const forwarded = req.headers["x-forwarded-proto"];
  const forwardedHttps = forwarded === "https" || (Array.isArray(forwarded) && forwarded.includes("https"));
  const secure = req.protocol === "https" || forwardedHttps || ENV.isProduction;
  return { httpOnly: true, path: "/", sameSite: "lax", secure };
}
