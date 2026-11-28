import { eq } from "drizzle-orm";
import type { Request, Response } from "express";
import { decideAccess, headCoachEmails, normalizeEmail } from "../shared/access";
import { db } from "./db";
import { env } from "./env";
import { memberships, users } from "./schema";
import { readSession } from "./session";

export type Context = {
  req: Request;
  res: Response;
  user: { id: number; email: string; name: string | null; openId: string } | null;
  role: "head_coach" | "coach" | null;
  allowed: boolean;
};

export async function createContext({ req, res }: { req: Request; res: Response }): Promise<Context> {
  const session = readSession(req.headers.cookie);
  if (!session) return { req, res, user: null, role: null, allowed: false };
  const found = await db.select().from(users).where(eq(users.openId, session.openId)).limit(1);
  const user = found[0];
  if (!user) return { req, res, user: null, role: null, allowed: false };
  const membership = (await db.select().from(memberships).where(eq(memberships.email, normalizeEmail(user.email))).limit(1))[0];
  const decision = decideAccess(
    user.email,
    membership ? { role: membership.role, active: Boolean(membership.active) } : null,
    headCoachEmails(env.headCoachEmails),
  );
  return {
    req,
    res,
    user: { id: user.id, email: user.email, name: user.name, openId: user.openId },
    role: decision.role,
    allowed: decision.allowed,
  };
}

export async function upsertUser(input: { openId: string; email: string; name: string | null; avatarUrl?: string | null }) {
  const email = normalizeEmail(input.email);
  const existing = (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
  if (existing) {
    await db.update(users).set({
      openId: input.openId,
      name: input.name ?? existing.name,
      avatarUrl: input.avatarUrl ?? existing.avatarUrl,
      lastSignedIn: new Date(),
    }).where(eq(users.id, existing.id));
    return existing.id;
  }
  const inserted = await db.insert(users).values({
    openId: input.openId,
    email,
    name: input.name,
    avatarUrl: input.avatarUrl ?? null,
    lastSignedIn: new Date(),
  });
  const header = inserted as { insertId?: number } | Array<{ insertId?: number }>;
  return Array.isArray(header) ? Number(header[0]?.insertId ?? 0) : Number(header.insertId ?? 0);
}
