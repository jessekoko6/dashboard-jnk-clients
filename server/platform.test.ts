import { afterEach, describe, expect, it, vi } from "vitest";
import { publicPlatformConfig, publicPlatformScript } from "./_core/publicConfig";
import { getSessionCookieOptions } from "./_core/cookies";
import { sdk } from "./_core/sdk";
import { listLLMModels } from "./_core/llm";
import { COOKIE_NAME } from "../shared/const";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("current platform integration", () => {
  it("exposes only whether Google sign-in is configured", () => {
    const env = { GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret", SESSION_SECRET: "signing-only-test", DATABASE_URL: "db-only-test", OPENAI_API_KEY: "model-key" };
    expect(publicPlatformConfig(env)).toEqual({ googleConfigured: true });
    const script = publicPlatformScript(env);
    for (const value of [env.GOOGLE_CLIENT_SECRET, env.SESSION_SECRET, env.DATABASE_URL, env.OPENAI_API_KEY]) expect(script).not.toContain(value);
    expect(script).toContain("googleConfigured");
  });

  it("does not call a model host when no key is set", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    await expect(listLLMModels()).resolves.toEqual({ object: "list", data: [] });
    expect(request).not.toHaveBeenCalled();
  });

  it("uses a Lax session cookie", () => {
    expect(COOKIE_NAME).not.toBe("app_session_id");
    expect(getSessionCookieOptions({ protocol: "https", headers: {} } as never)).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax" });
    expect(getSessionCookieOptions({ protocol: "http", headers: {} } as never)).toMatchObject({ secure: false, sameSite: "lax" });
  });

  it("binds signed app sessions to this app and accepts an empty display name", async () => {
    vi.stubEnv("SESSION_SECRET", "unit-test-signing-key-never-deployed");
    const token = await sdk.signSession({ openId: "user-test", appId: "jnkcare", name: "" });
    expect(await sdk.verifySession(token)).toMatchObject({ openId: "user-test" });
    const foreign = await sdk.signSession({ openId: "user-test", appId: "other-app", name: "" });
    expect(await sdk.verifySession(foreign)).toBeNull();
  });
});
