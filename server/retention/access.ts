import { and, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import type { AccessInfo, AppRole } from "@shared/retention";
import { retentionMemberships } from "../../drizzle/schema";
import { getDb } from "../db";
import { ENV } from "../_core/env";
import type { AuthenticatedUser } from "../_core/sdk";
import { randomUUID } from "node:crypto";

export type LiveAccess = AccessInfo & {
  membershipId: string | null;
};

export function normalizeEmail(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase();
  return normalized && normalized.includes("@") ? normalized : null;
}

function approvedHeadEmails(): Set<string> {
  return new Set(
    ENV.headCoachEmails
      .split(",")
      .map(value => normalizeEmail(value))
      .filter((value): value is string => Boolean(value))
  );
}

function pendingAccess(user: AuthenticatedUser): LiveAccess {
  return {
    role: "pending",
    name: user.name || "Pending staff member",
    email: normalizeEmail(user.email),
    coachId: null,
    membershipId: null,
  };
}

export function isCronIdentity(user: AuthenticatedUser | null | undefined): boolean {
  return Boolean(user?.isCron || user?.openId.startsWith("cron_"));
}

/**
 * Resolve an application approval record. A membership can be pre-provisioned
 * by email, but attaches to an auth user only after that exact normalized OAuth
 * email is presented. The env bootstrap is deliberately allowlist-only.
 */
export async function resolveLiveAccess(
  user: AuthenticatedUser | null | undefined
): Promise<LiveAccess> {
  if (!user || isCronIdentity(user)) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "A signed-in staff identity is required." });
  }

  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database is unavailable." });

  const byUser = await db
    .select()
    .from(retentionMemberships)
    .where(eq(retentionMemberships.userId, user.id))
    .limit(1);
  let membership = byUser[0];
  const email = normalizeEmail(user.email);

  if (!membership && email) {
    const preapproved = await db
      .select()
      .from(retentionMemberships)
      .where(and(eq(retentionMemberships.email, email), isNull(retentionMemberships.userId)))
      .limit(1);
    if (preapproved[0]) {
      // The guarded WHERE prevents a second account from taking an email mapping.
      await db
        .update(retentionMemberships)
        .set({ userId: user.id })
        .where(and(eq(retentionMemberships.id, preapproved[0].id), isNull(retentionMemberships.userId)));
      const attached = await db
        .select()
        .from(retentionMemberships)
        .where(eq(retentionMemberships.userId, user.id))
        .limit(1);
      membership = attached[0];
    }
  }

  if (!membership) {
    const allowlisted = user.openId === ENV.ownerOpenId || (email ? approvedHeadEmails().has(email) : false);
    if (allowlisted) {
      const bootstrapId = randomUUID();
      try {
        await db.insert(retentionMemberships).values({
          id: bootstrapId,
          userId: user.id,
          email: email ?? `open-id:${user.openId}`,
          name: user.name || "Approved Head Coach",
          role: "head_coach",
          coachId: null,
          approvedAt: new Date(),
        });
      } catch {
        // Another authenticated request may have performed the same approved bootstrap.
      }
      const inserted = await db
        .select()
        .from(retentionMemberships)
        .where(eq(retentionMemberships.userId, user.id))
        .limit(1);
      membership = inserted[0];
    }
  }

  if (!membership) return pendingAccess(user);
  return {
    role: membership.role as AppRole,
    name: membership.name,
    email: membership.email,
    coachId: membership.coachId,
    membershipId: membership.id,
  };
}

export async function requireLiveStaff(user: AuthenticatedUser | null | undefined): Promise<LiveAccess> {
  const access = await resolveLiveAccess(user);
  if (access.role === "pending") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Live client data requires an approved coach or Head Coach membership." });
  }
  if (access.role === "coach" && !access.coachId) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Coach access is awaiting an approved coach ID mapping." });
  }
  return access;
}

export async function requireHeadCoach(user: AuthenticatedUser | null | undefined): Promise<LiveAccess> {
  const access = await requireLiveStaff(user);
  if (access.role !== "head_coach") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Head Coach access is required." });
  }
  return access;
}

/** Use this before any case/client query; it is intentionally not client-supplied. */
export function scopedCoachId(access: LiveAccess, requestedCoachId?: string): string | undefined {
  if (access.role === "head_coach") return requestedCoachId;
  if (!access.coachId) throw new TRPCError({ code: "FORBIDDEN", message: "Coach assignment is missing." });
  return access.coachId;
}

export function canAccessCoachId(access: Pick<LiveAccess, "role" | "coachId">, coachId: string): boolean {
  return access.role === "head_coach" || (access.role === "coach" && access.coachId === coachId);
}
