import { and, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { retentionWebhookKeys } from "../../drizzle/schema";
import { getDb } from "../db";
import { ENV } from "../_core/env";
import type { LiveAccess } from "./access";
import { bearerToken, createWebhookToken, equalDigest, sha256 } from "./security";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;

function requireDb(db: Database | null): Database {
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database is unavailable." });
  return db;
}

export async function provisionWebhookKey(access: LiveAccess): Promise<{ keyId: string; token: string; warning: string }> {
  if (access.role !== "head_coach" || !access.membershipId) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Head Coach access is required to provision a webhook key." });
  }
  const db = requireDb(await getDb());
  const active = await db.select({ id: retentionWebhookKeys.id }).from(retentionWebhookKeys).where(isNull(retentionWebhookKeys.revokedAt)).limit(1);
  if (active[0]) {
    throw new TRPCError({ code: "CONFLICT", message: "An application-managed webhook key is already active. Revoke it deliberately before provisioning another key." });
  }
  const token = createWebhookToken();
  const keyId = randomUUID();
  await db.insert(retentionWebhookKeys).values({
    id: keyId,
    digest: sha256(token),
    label: "GHL integration key",
    issuedByMembershipId: access.membershipId,
  });
  return {
    keyId,
    token,
    warning: "Copy this token now. It is shown once, is never stored in raw form, and must be configured as the GHL Bearer secret.",
  };
}

export async function revokeWebhookKey(access: LiveAccess, keyId: string): Promise<void> {
  if (access.role !== "head_coach" || !access.membershipId) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Head Coach access is required to revoke a webhook key." });
  }
  const db = requireDb(await getDb());
  const result = await db.update(retentionWebhookKeys).set({ revokedAt: new Date(), revokedByMembershipId: access.membershipId }).where(and(eq(retentionWebhookKeys.id, keyId), isNull(retentionWebhookKeys.revokedAt)));
  if (result[0].affectedRows === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Active webhook key not found." });
}

export async function webhookKeyStatus(): Promise<{ envConfigured: boolean; managedKeyConfigured: boolean; keyId: string | null; issuedAt: string | null; lastUsedAt: string | null }> {
  const db = requireDb(await getDb());
  const managed = await db.select({ id: retentionWebhookKeys.id, issuedAt: retentionWebhookKeys.issuedAt, lastUsedAt: retentionWebhookKeys.lastUsedAt }).from(retentionWebhookKeys).where(isNull(retentionWebhookKeys.revokedAt)).limit(1);
  return { envConfigured: Boolean(ENV.webhookSecret), managedKeyConfigured: Boolean(managed[0]), keyId: managed[0]?.id ?? null, issuedAt: managed[0]?.issuedAt.toISOString() ?? null, lastUsedAt: managed[0]?.lastUsedAt?.toISOString() ?? null };
}

/** Validates a Bearer token against optional environment and managed digest keys. */
export async function authenticateWebhookAuthorization(header: string | undefined): Promise<{ authenticated: boolean; configured: boolean }> {
  const token = bearerToken(header);
  const envConfigured = Boolean(ENV.webhookSecret);
  const db = requireDb(await getDb());
  const managedKeys = await db.select().from(retentionWebhookKeys).where(isNull(retentionWebhookKeys.revokedAt));
  const configured = envConfigured || managedKeys.length > 0;
  if (!configured || !token) return { authenticated: false, configured };
  const actual = sha256(token);
  let matchedKeyId: string | null = null;
  // Evaluate all active digests without short-circuiting to avoid a key-position timing leak.
  let matched = envConfigured ? equalDigest(actual, sha256(ENV.webhookSecret)) : false;
  for (const key of managedKeys) {
    const matches = equalDigest(actual, key.digest);
    if (matches) matchedKeyId = key.id;
    matched = matched || matches;
  }
  if (matchedKeyId) {
    await db.update(retentionWebhookKeys).set({ lastUsedAt: new Date() }).where(eq(retentionWebhookKeys.id, matchedKeyId));
  }
  return { authenticated: matched, configured };
}
