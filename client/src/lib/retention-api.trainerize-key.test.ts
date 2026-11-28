import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { RetentionApiError, retentionApi } from "./retention-api";
import { TrainerizeMessageSetup } from "../components/TrainerizeMessageSetup";

const fixtures = vi.hoisted(() => ({
  workspace: {} as Record<string, unknown>,
  setup: {} as Record<string, unknown>,
  query: vi.fn(),
}));
vi.mock("@/contexts/RetentionWorkspaceContext", () => ({
  useRetentionWorkspace: () => fixtures.workspace,
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => {
    fixtures.query();
    return fixtures.setup;
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("wouter", () => ({
  Link: ({
    children,
    href,
    className,
  }: {
    children: unknown;
    href: string;
    className?: string;
  }) => createElement("a", { href, className }, children as string),
}));

// Synthetic fixtures only. No real credentials or production requests.
const issuedValue = "SYNTHETIC_PROVIDER_VALUE_123456";
const keyId = "fixture-import-id";
const response = (json: unknown, status = 200) =>
  new Response(JSON.stringify(json), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const success = (json: unknown) => ({ result: { data: { json } } });

beforeEach(() => {
  fixtures.query.mockClear();
  fixtures.workspace = {
    mode: "live",
    auth: { isAuthenticated: true, loading: false },
    authIdentity: "id:synthetic-head",
    access: { isSuccess: true },
    isHeadCoach: true,
  };
  fixtures.setup = {
    isSuccess: true,
    isLoading: false,
    isError: false,
    isFetching: false,
    dataUpdatedAt: 1,
    data: {
      groupId: "synthetic-group",
      receiverPath: "/api/integrations/trainerize/messages",
      eventType: "msg.received",
      headerName: "TR-SecretKey",
      keyConfigured: false,
      keyId: null,
      state: "awaiting_key",
      issuedAt: null,
      lastAuthenticatedAt: null,
      lastReceivedAt: null,
      lastProcessedAt: null,
      counts: { queued: 0, processed: 0, ignored: 0, review: 0, failed: 0 },
      workerIntervalMinutes: 5,
      historicalCoverage: "No historical backfill.",
    },
  };
});
afterEach(() => vi.unstubAllGlobals());

describe("Trainerize-issued key frontend import", () => {
  it("sends only a POST body and returns only the non-secret key ID", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(response(success({ keyId, token: issuedValue })));
    vi.stubGlobal("fetch", fetch);
    expect(
      await retentionApi.importTrainerizeMessageKey({ token: issuedValue })
    ).toEqual({ keyId });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/trpc/retention.importTrainerizeMessageKey");
    expect(url).not.toContain(issuedValue);
    expect(init).toMatchObject({
      method: "POST",
      credentials: "include",
      cache: "no-store",
    });
    expect(JSON.parse(init.body)).toEqual({ json: { token: issuedValue } });
    expect(JSON.stringify(init.headers)).not.toContain(issuedValue);
    expect(
      (retentionApi as Record<string, unknown>).provisionTrainerizeMessageKey
    ).toBeUndefined();
  });

  it.each([
    ["HTTP error", () => response({ error: { message: issuedValue } }, 400)],
    [
      "tRPC error envelope",
      () => response({ error: { json: { message: issuedValue } } }),
    ],
    ["malformed response", () => response(success({ token: issuedValue }))],
    ["non-JSON response", () => new Response(issuedValue)],
  ])(
    "uses a generic error without input or provider details for %s",
    async (_label, makeResponse) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeResponse()));
      const error = await retentionApi
        .importTrainerizeMessageKey({ token: issuedValue })
        .catch(error => error);
      expect(error).toBeInstanceOf(RetentionApiError);
      expect(error.message).toBe(
        "The Trainerize verification key import could not be confirmed."
      );
      expect(error.stack).not.toContain(issuedValue);
      expect(error.cause).toBeUndefined();
      expect(JSON.stringify(error)).not.toContain(issuedValue);
    }
  );

  it("sanitizes network errors without retaining their cause", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(issuedValue)));
    const error = await retentionApi
      .importTrainerizeMessageKey({ token: issuedValue })
      .catch(error => error);
    expect(error.message).not.toContain(issuedValue);
    expect(error.stack).not.toContain(issuedValue);
    expect(error.cause).toBeUndefined();
  });

  it.each([
    "short",
    "a".repeat(257),
    "a".repeat(16) + " ",
    "a".repeat(16) + "\n",
    "é".repeat(16),
    "!".repeat(16),
  ])(
    "rejects invalid input generically without making a request",
    async token => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(
        retentionApi.importTrainerizeMessageKey({ token })
      ).rejects.toMatchObject({
        message:
          "The Trainerize verification key import could not be confirmed.",
        status: 400,
      });
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it.each(["a".repeat(16), "Z_-" + "a".repeat(253)])(
    "accepts bounded safe ASCII provider values",
    async token => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(response(success({ keyId })))
      );
      expect(await retentionApi.importTrainerizeMessageKey({ token })).toEqual({
        keyId,
      });
    }
  );
});

describe("protected Trainerize key setup", () => {
  const render = () =>
    renderToStaticMarkup(createElement(TrainerizeMessageSetup));

  it("offers an empty protected password import and the unchanged published event URL", () => {
    const html = render();
    expect(html).toContain("Trainerize-issued verification key");
    expect(html).toContain("Import Trainerize verification key");
    expect(html).toMatch(/type="password"[^>]*autoComplete="off"/);
    expect(html).toMatch(/type="password"[^>]*value=""/);
    expect(html).toContain('data-no-record="true"');
    expect(html).toContain("no-record");
    expect(html).toContain("/api/integrations/trainerize/messages");
    expect(html).toContain("automatically generates");
    expect(html).not.toContain("Generate dedicated message key");
    expect(html).not.toContain("Copy key securely");
    expect(html).not.toContain("Dismiss one-time copy");
  });

  it("hides input once configured and preserves first-receipt versus key-configured readiness", () => {
    fixtures.setup.data = {
      ...(fixtures.setup.data as object),
      keyConfigured: true,
      keyId,
      state: "awaiting_first_event",
    };
    const html = render();
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('id="trainerize-message-secret"');
    expect(html).toContain("no retrieval or replacement is needed");
    expect(html).toContain("explicitly revoke");
    expect(html).toContain("waiting for Trainerize registration / first event");
    expect(html).toContain("Revoke locally imported verification key");
    expect(html).not.toContain("Verified incoming text processed");
  });

  it.each([
    { mode: "demo" },
    { isHeadCoach: false },
    { authIdentity: null },
    { auth: { isAuthenticated: false, loading: false } },
    { auth: { isAuthenticated: true, loading: true } },
    { access: { isSuccess: false } },
  ])(
    "does not mount or query setup outside authorized live Head Coach access",
    override => {
      fixtures.workspace = { ...fixtures.workspace, ...override };
      expect(render()).toBe("");
      expect(fixtures.query).not.toHaveBeenCalled();
    }
  );

  it("keeps draft input local and clears it before refreshing after import", () => {
    const source = readFileSync(
      "client/src/components/TrainerizeMessageSetup.tsx",
      "utf8"
    );
    expect(source).toContain('useState("")');
    expect(source).toContain("key={authIdentity}");
    expect(source).not.toMatch(
      /localStorage|sessionStorage|console\.|useMutation\(/
    );
    expect(source).not.toContain("defaultValue");
    const handler = source.slice(
      source.indexOf("async function importKey()"),
      source.indexOf("async function revokeKey()")
    );
    const clear = handler.indexOf('setVerificationKey("")');
    expect(clear).toBeGreaterThan(
      handler.indexOf("await retentionApi.importTrainerizeMessageKey")
    );
    expect(clear).toBeLessThan(handler.indexOf("invalidateQueries"));
    expect(source).toContain(
      "DOES NOT rotate or replace the Trainerize/provider key"
    );
    expect(source).toContain("stops queued message fetching");
  });
});
