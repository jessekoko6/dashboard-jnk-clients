import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer } from "node:http";
import { COOKIE_NAME, TEAM_SESSION_MS } from "../shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { configuredTeamPasscode, passcodesMatch, registerPasscodeRoutes, resetPasscodeRateLimitForTests } from "./_core/passcode";
import { sdk } from "./_core/sdk";
import { TEAM_PASSCODE_EMAIL, TEAM_PASSCODE_NAME, TEAM_PASSCODE_OPEN_ID } from "./retention/access";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

const PASSCODE = "synthetic-team-passcode-never-deployed";
const teamUser = {
  id: 42,
  openId: TEAM_PASSCODE_OPEN_ID,
  email: TEAM_PASSCODE_EMAIL,
  name: TEAM_PASSCODE_NAME,
  loginMethod: "passcode",
  role: "user" as const,
  createdAt: new Date(),
  updatedAt: new Date(),
  lastSignedIn: new Date(),
};

const mocks = vi.hoisted(() => ({
  upsertUser: vi.fn(),
  getUserByOpenId: vi.fn(),
  ensureTeamPasscodeMembership: vi.fn(),
}));

vi.mock("./db", () => ({
  upsertUser: mocks.upsertUser,
  getUserByOpenId: mocks.getUserByOpenId,
  getDb: vi.fn(),
}));

vi.mock("./retention/access", async () => {
  const actual = await vi.importActual<typeof import("./retention/access")>("./retention/access");
  return {
    ...actual,
    ensureTeamPasscodeMembership: mocks.ensureTeamPasscodeMembership,
  };
});

async function withServer(run: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  registerPasscodeRoutes(app);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

async function postPasscode(baseUrl: string, passcode: unknown, cookie?: string) {
  return fetch(`${baseUrl}/api/auth/passcode`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ passcode }),
  });
}

function sessionCookie(response: Response): string | undefined {
  const header = response.headers.getSetCookie?.() ?? [];
  return header.find(value => value.startsWith(`${COOKIE_NAME}=`));
}

beforeEach(() => {
  resetPasscodeRateLimitForTests();
  vi.stubEnv("SESSION_SECRET", "unit-test-signing-key-never-deployed");
  vi.stubEnv("DASHBOARD_TEAM_PASSCODE", PASSCODE);
  mocks.upsertUser.mockReset().mockResolvedValue(undefined);
  mocks.getUserByOpenId.mockReset().mockResolvedValue(teamUser);
  mocks.ensureTeamPasscodeMembership.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetPasscodeRateLimitForTests();
});

describe("team passcode helpers", () => {
  it("fails closed when the env passcode is unset or blank", () => {
    expect(configuredTeamPasscode("")).toBeNull();
    expect(configuredTeamPasscode("   ")).toBeNull();
    expect(configuredTeamPasscode(PASSCODE)).toBe(PASSCODE);
  });

  it("compares passcodes without accepting a wrong value", () => {
    expect(passcodesMatch(PASSCODE, PASSCODE)).toBe(true);
    expect(passcodesMatch("wrong-passcode", PASSCODE)).toBe(false);
    expect(passcodesMatch("", PASSCODE)).toBe(false);
  });
});

describe("team passcode login", () => {
  it("signs in with the configured passcode and sets a long-lived session cookie", async () => {
    await withServer(async baseUrl => {
      const response = await postPasscode(baseUrl, PASSCODE);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true });
      const cookie = sessionCookie(response);
      expect(cookie).toBeTruthy();
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(new RegExp(`Max-Age=${Math.floor(TEAM_SESSION_MS / 1000)}`));
      expect(mocks.upsertUser).toHaveBeenCalledWith(expect.objectContaining({
        openId: TEAM_PASSCODE_OPEN_ID,
        loginMethod: "passcode",
      }));
    });
  });

  it("rejects an invalid passcode and does not create a session", async () => {
    await withServer(async baseUrl => {
      const response = await postPasscode(baseUrl, "not-the-team-passcode");
      expect(response.status).toBe(401);
      expect(sessionCookie(response)).toBeUndefined();
      expect(mocks.upsertUser).not.toHaveBeenCalled();
    });
  });

  it("fails closed when DASHBOARD_TEAM_PASSCODE is unset or empty", async () => {
    await withServer(async baseUrl => {
      vi.stubEnv("DASHBOARD_TEAM_PASSCODE", "");
      const empty = await postPasscode(baseUrl, "");
      expect(empty.status).toBe(503);
      expect(sessionCookie(empty)).toBeUndefined();

      vi.stubEnv("DASHBOARD_TEAM_PASSCODE", "   ");
      const blank = await postPasscode(baseUrl, "   ");
      expect(blank.status).toBe(503);

      delete process.env.DASHBOARD_TEAM_PASSCODE;
      const unset = await postPasscode(baseUrl, PASSCODE);
      expect(unset.status).toBe(503);
      expect(mocks.upsertUser).not.toHaveBeenCalled();
    });
  });

  it("keeps the signed session valid after login", async () => {
    await withServer(async baseUrl => {
      const response = await postPasscode(baseUrl, PASSCODE);
      const cookie = sessionCookie(response);
      const token = cookie?.split(";")[0]?.slice(`${COOKIE_NAME}=`.length);
      expect(token).toBeTruthy();
      expect(await sdk.verifySession(token)).toMatchObject({ openId: TEAM_PASSCODE_OPEN_ID });

      const user = await sdk.authenticateRequest({
        headers: { cookie: `${COOKIE_NAME}=${token}` },
      } as never);
      expect(user.openId).toBe(TEAM_PASSCODE_OPEN_ID);
    });
  });

  it("clears the passcode session on logout", async () => {
    await withServer(async baseUrl => {
      const response = await postPasscode(baseUrl, PASSCODE);
      expect(response.status).toBe(200);

      const clearedCookies: Array<{ name: string; options: Record<string, unknown> }> = [];
      const ctx: TrpcContext = {
        user: teamUser,
        req: { protocol: "https", headers: {} } as TrpcContext["req"],
        res: {
          clearCookie: (name: string, options: Record<string, unknown>) => {
            clearedCookies.push({ name, options });
          },
        } as TrpcContext["res"],
      };
      await expect(appRouter.createCaller(ctx).auth.logout()).resolves.toEqual({ success: true });
      expect(clearedCookies).toEqual([
        expect.objectContaining({
          name: COOKIE_NAME,
          options: expect.objectContaining({
            ...getSessionCookieOptions(ctx.req),
            maxAge: -1,
          }),
        }),
      ]);

      await expect(sdk.authenticateRequest({ headers: {} } as never)).rejects.toThrow();
    });
  });
});
