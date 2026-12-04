import { describe, expect, it, vi } from "vitest";
import { assessZoomScopes, listPastInstances, testZoomConnection } from "../integrations/zoomClient";
import { syncZoomAttendance } from "./zoomSync";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../db", () => ({ getDb: mocks.getDb }));

const env = {
  ZOOM_ACCOUNT_ID: "account",
  ZOOM_CLIENT_ID: "client",
  ZOOM_CLIENT_SECRET: "secret",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("zoom connection test", () => {
  it("fails closed without credentials and does not call the network", async () => {
    const fetchImpl = vi.fn();
    const report = await testZoomConnection({ fetchImpl, env: {} });
    expect(report).toEqual({
      pass: false,
      auth: "fail",
      scopes: "not_checked",
      detail: "Zoom credentials are not configured.",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("passes only the two approved scopes and does not read participants", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      access_token: "token-value",
      scope: "meeting:read:list_past_instances:admin report:read:list_meeting_participants:admin",
    }));
    const report = await testZoomConnection({ fetchImpl, env });
    expect(report.pass).toBe(true);
    expect(report.scopes).toBe("pass");
    expect(JSON.stringify(report)).not.toContain("token-value");
    expect(JSON.stringify(report)).not.toContain("secret");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe("https://zoom.us/oauth/token");
  });

  it("fails extra or missing scopes without echoing the scope list", async () => {
    expect(assessZoomScopes("meeting:read:list_past_instances:admin")).toBe("fail");
    expect(assessZoomScopes("")).toBe("unverifiable");
    const fetchImpl = vi.fn(async () => jsonResponse({
      access_token: "token-value",
      scope: "meeting:read:list_past_instances:admin report:read:list_meeting_participants:admin user:read:admin",
    }));
    const report = await testZoomConnection({ fetchImpl, env });
    expect(report.pass).toBe(false);
    expect(report.auth).toBe("pass");
    expect(report.scopes).toBe("fail");
    expect(JSON.stringify(report)).not.toContain("user:read:admin");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refuses a meeting outside the allowlist before any request", async () => {
    const fetchImpl = vi.fn();
    await expect(listPastInstances(fetchImpl, "token", "11111111111")).rejects.toMatchObject({ code: "rejected" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("zoom sync flag", () => {
  it("does not sync unless the flag is exactly true", async () => {
    const fetchImpl = vi.fn();
    await expect(syncZoomAttendance({ fetchImpl, env: { ZOOM_SYNC_ENABLED: "false" } })).resolves.toMatchObject({
      status: "disabled",
    });
    await expect(syncZoomAttendance({ fetchImpl, env: {} })).resolves.toMatchObject({ status: "disabled" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports an invisible allowlisted meeting as an error and does not read participants", async () => {
    mocks.getDb.mockResolvedValue({
      select() {
        throw new Error("unexpected query");
      },
    });
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes("oauth/token")) {
        return jsonResponse({
          access_token: "token-value",
          scope: "meeting:read:list_past_instances:admin report:read:list_meeting_participants:admin",
        });
      }
      return jsonResponse({}, 404);
    });
    const result = await syncZoomAttendance({
      fetchImpl,
      env: { ...env, ZOOM_SYNC_ENABLED: "true" },
    });
    expect(result).toMatchObject({
      status: "error",
      heldCalls: 0,
      message: "An allowlisted group call was not visible to this Zoom app. No absence was recorded.",
    });
    expect(JSON.stringify(result)).not.toContain("token-value");
    expect(fetchImpl.mock.calls.some(call => String(call[0]).includes("/past_meetings/83553279771"))).toBe(true);
    expect(fetchImpl.mock.calls.some(call => String(call[0]).includes("/report/"))).toBe(false);
  });
});
