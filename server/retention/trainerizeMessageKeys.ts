import { and, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { retentionTrainerizeMessageKeys as keys } from "../../drizzle/schema";
import { getDb } from "../db";
import { ENV } from "../_core/env";
import type { LiveAccess } from "./access";
import { equalDigest, sha256 } from "./security";

export type TrainerizeMessageAuth = { keyId: string; groupId: string };
export type TrainerizeMessageDatabase = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export function requireTrainerizeMessageHeadCoach(access: LiveAccess): void {
  if (access?.role !== "head_coach" || !access.membershipId) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Head Coach access is required." });
  }
}

/** Provider-issued safe ASCII only; preserve every accepted byte, including case. */
export function isTrainerizeMessageKeyToken(value: unknown): value is string {
  return typeof value === "string" && value.length >= 16 && value.length <= 256 &&
    !/[^A-Za-z0-9_-]/.test(value);
}

export function configuredTrainerizeMessageGroup(): string | null {
  const group = ENV.trainerizeGroupId;
  return group && group.length <= 191 && group.trim() === group ? group : null;
}

export async function trainerizeMessageDb(): Promise<TrainerizeMessageDatabase> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Messages are unavailable." });
  return db;
}

function duplicate(error: unknown): boolean {
  const value = error as { code?: string; cause?: { code?: string } } | null;
  return value?.code === "ER_DUP_ENTRY" || value?.cause?.code === "ER_DUP_ENTRY";
}

export async function importTrainerizeMessageKey(access: LiveAccess, token: string): Promise<{ keyId: string }> {
  requireTrainerizeMessageHeadCoach(access);
  if (!isTrainerizeMessageKeyToken(token)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid receiver key." });
  }
  const groupId = configuredTrainerizeMessageGroup();
  if (!groupId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Trainerize setup is incomplete." });
  const db = await trainerizeMessageDb();
  const keyId = randomUUID();
  try {
    // The nullable unique activeGroupId serializes concurrent imports without
    // overwriting an existing key. Only the exact provider token's digest is saved.
    await db.insert(keys).values({
      id: keyId, groupId, activeGroupId: groupId, digest: sha256(token),
      issuedByMembershipId: access.membershipId,
    });
  } catch (error) {
    if (duplicate(error)) {
      throw new TRPCError({ code: "CONFLICT", message: "Revoke the existing receiver key before importing another." });
    }
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Receiver setup is unavailable." });
  }
  return { keyId };
}

/** Removes local acceptance only; does not rotate or change Trainerize's key. */
export async function revokeTrainerizeMessageKey(access: LiveAccess, keyId: string): Promise<void> {
  requireTrainerizeMessageHeadCoach(access);
  if (!/^[0-9a-f-]{36}$/i.test(keyId)) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid key selection." });
  const db = await trainerizeMessageDb();
  try {
    const result = await db.update(keys).set({
      revokedAt: new Date(), activeGroupId: null, revokedByMembershipId: access.membershipId,
    }).where(and(eq(keys.id, keyId), isNull(keys.revokedAt)));
    if (result[0].affectedRows !== 1) throw new TRPCError({ code: "NOT_FOUND", message: "Active receiver key not found." });
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Receiver setup is unavailable." });
  }
}

/** Dedicated header only; never accepts GHL/Bearer/environment webhook secrets. */
export async function authenticateTrainerizeMessageKey(header: string | undefined): Promise<TrainerizeMessageAuth | null> {
  if (!isTrainerizeMessageKeyToken(header)) return null;
  const groupId = configuredTrainerizeMessageGroup();
  if (!groupId) return null;
  const db = await trainerizeMessageDb();
  const rows = await db.select({ id: keys.id, digest: keys.digest }).from(keys)
    .where(and(eq(keys.activeGroupId, groupId), eq(keys.groupId, groupId), isNull(keys.revokedAt))).limit(1);
  const row = rows[0];
  return row && equalDigest(sha256(header), row.digest) ? { keyId: row.id, groupId } : null;
}
