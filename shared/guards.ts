import { timingSafeEqual } from "node:crypto";

export function secretsMatch(provided: string | undefined, expected: string | undefined): boolean {
  if (!expected || !provided) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function bearer(authorization: string | undefined): string | undefined {
  if (!authorization) return undefined;
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim();
}

export function webhookAuthorized(
  headers: Record<string, string | undefined>,
  secret: string | undefined,
): boolean {
  const provided = headers["x-jnk-webhook-secret"] || headers["x-webhook-secret"] || bearer(headers.authorization);
  return secretsMatch(provided, secret);
}

export function trainerizeWebhookAuthorized(
  headers: Record<string, string | undefined>,
  secrets: { trainerize?: string; fallback?: string },
): boolean {
  return secretsMatch(headers["tr-secretkey"], secrets.trainerize || secrets.fallback);
}

export function cronAuthorized(
  headers: Record<string, string | undefined>,
  secret: string | undefined,
): boolean {
  const provided = headers["x-cron-secret"] || bearer(headers.authorization);
  return secretsMatch(provided, secret);
}

export async function runWithLock(
  lock: { tryLock: () => Promise<boolean>; unlock: () => Promise<void> },
  work: () => Promise<void>,
): Promise<{ skipped: boolean }> {
  const got = await lock.tryLock();
  if (!got) return { skipped: true };
  try {
    await work();
    return { skipped: false };
  } finally {
    await lock.unlock();
  }
}
