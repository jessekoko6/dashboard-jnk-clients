import { describe, expect, it } from "vitest";
import { SEEDED_HEAD_COACH, decideAccess, headCoachEmails, sessionCookieAttributes } from "./access";

describe("coach access", () => {
  const heads = headCoachEmails("Emma@jnk.example");

  it("always includes the seeded head coach", () => {
    expect(heads.has(SEEDED_HEAD_COACH)).toBe(true);
    expect(decideAccess(" JesseKoko6@gmail.com ", null, heads)).toMatchObject({
      allowed: true,
      role: "head_coach",
    });
  });

  it("lets an active membership in and blocks everyone else", () => {
    expect(decideAccess("coach@jnk.example", { role: "coach", active: true }, heads).allowed).toBe(true);
    expect(decideAccess("coach@jnk.example", { role: "coach", active: false }, heads)).toMatchObject({
      allowed: false,
      reason: "inactive",
    });
    expect(decideAccess("stranger@example.com", null, heads)).toMatchObject({
      allowed: false,
      reason: "not_on_roster",
    });
  });

  it("uses a Lax session cookie", () => {
    expect(sessionCookieAttributes("http://127.0.0.1:4317", false)).toMatchObject({
      sameSite: "lax",
      httpOnly: true,
      secure: false,
    });
    expect(sessionCookieAttributes("https://care.example.com", true).secure).toBe(true);
  });
});
