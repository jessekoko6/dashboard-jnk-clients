export const SEEDED_HEAD_COACH = "jessekoko6@gmail.com";

export type MembershipRole = "head_coach" | "coach";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function headCoachEmails(configured: string | undefined): Set<string> {
  const fromEnv = (configured ?? "")
    .split(",")
    .map(normalizeEmail)
    .filter(Boolean);
  return new Set([SEEDED_HEAD_COACH, ...fromEnv]);
}

export function decideAccess(
  email: string,
  membership: { role: string; active: boolean } | null,
  heads: Set<string>,
): { allowed: boolean; role: MembershipRole | null; reason: "head_coach" | "membership" | "inactive" | "not_on_roster" } {
  const normalized = normalizeEmail(email);
  if (heads.has(normalized)) {
    return { allowed: true, role: "head_coach", reason: "head_coach" };
  }
  if (membership?.active && (membership.role === "head_coach" || membership.role === "coach")) {
    return { allowed: true, role: membership.role, reason: "membership" };
  }
  if (membership && !membership.active) {
    return { allowed: false, role: null, reason: "inactive" };
  }
  return { allowed: false, role: null, reason: "not_on_roster" };
}

export function sessionCookieAttributes(appUrl: string, production: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: production || appUrl.startsWith("https://"),
    path: "/",
    maxAge: 60 * 60 * 24 * 14,
  };
}
