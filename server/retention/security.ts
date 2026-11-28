import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Generates 32 random bytes encoded for safe Bearer transport. */
export function createWebhookToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Constant-time compare for equal-length SHA-256 hex digests. */
export function equalDigest(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  const comparable = actualBytes.length === expectedBytes.length
    ? actualBytes
    : Buffer.alloc(expectedBytes.length);
  return timingSafeEqual(comparable, expectedBytes) && actualBytes.length === expectedBytes.length;
}

export function bearerToken(header: string | undefined): string | null {
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token.length > 0 && token.length <= 512 ? token : null;
}

export function safeErrorDetail(error: unknown, fallback: string): string {
  const value = error instanceof Error ? error.message : "";
  // Never persist request headers, credentials, upstream response bodies, or raw tokens.
  if (!value || /authorization|bearer|token|password|secret|api[_ -]?key/i.test(value)) return fallback;
  return value.slice(0, 300);
}
