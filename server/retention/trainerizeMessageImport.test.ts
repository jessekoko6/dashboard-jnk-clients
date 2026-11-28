import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import type { LiveAccess } from "./access";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(), requireHeadCoach: vi.fn(), importKey: vi.fn(),
}));
vi.mock("../db", () => ({ getDb: mocks.getDb }));
vi.mock("./access", () => ({
  requireHeadCoach: mocks.requireHeadCoach, requireLiveStaff: vi.fn(), resolveLiveAccess: vi.fn(),
}));
vi.mock("./trainerizeMessages", () => ({
  importTrainerizeMessageKey: mocks.importKey, revokeTrainerizeMessageKey: vi.fn(),
  trainerizeMessageSetup: vi.fn(), getTrainerizeMessageInbox: vi.fn(),
}));
import { retentionRouter } from "./router";

const providerToken = "0123456789abcdef0123456789abcdef";
const keyId = "11111111-1111-4111-8111-111111111111";
const head: LiveAccess = {
  role: "head_coach", membershipId: "fixture-membership", coachId: null,
  name: "Synthetic Head", email: null,
};
const caller = () => retentionRouter.createCaller({ user: { id: 1 } } as never);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getDb.mockImplementation(() => { throw new Error("Unexpected database access in router test."); });
  mocks.requireHeadCoach.mockResolvedValue(head);
  mocks.importKey.mockResolvedValue({ keyId });
});

describe("protected Trainerize provider-key import mutation", () => {
  it("passes the exact provider token to the authorized import and returns only keyId", async () => {
    expect(await caller().importTrainerizeMessageKey({ token: providerToken })).toEqual({ keyId });
    expect(mocks.importKey).toHaveBeenCalledWith(head, providerToken);
    expect(mocks.requireHeadCoach).toHaveBeenCalledTimes(1);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("removes the incompatible local provisioning procedure", () => {
    expect(retentionRouter._def.procedures).not.toHaveProperty("provisionTrainerizeMessageKey");
    expect(retentionRouter._def.procedures).toHaveProperty("importTrainerizeMessageKey");
  });

  it("rejects anonymous callers before membership resolution or import", async () => {
    const anonymous = retentionRouter.createCaller({ user: null } as never);
    await expect(anonymous.importTrainerizeMessageKey({ token: providerToken })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.requireHeadCoach).not.toHaveBeenCalled();
    expect(mocks.importKey).not.toHaveBeenCalled(); expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("rejects unapproved callers before validating their input or importing", async () => {
    mocks.requireHeadCoach.mockRejectedValue(new TRPCError({ code: "FORBIDDEN", message: "Head Coach access is required." }));
    await expect(caller().importTrainerizeMessageKey({ token: "invalid" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.importKey).not.toHaveBeenCalled(); expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("rejects fabricated Head Coach access without membership before input validation", async () => {
    mocks.requireHeadCoach.mockResolvedValue({ ...head, membershipId: null });
    await expect(caller().importTrainerizeMessageKey({ token: "invalid" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.importKey).not.toHaveBeenCalled(); expect(mocks.getDb).not.toHaveBeenCalled();
  });

  const invalidInputs: unknown[] = [
    undefined, null, [], providerToken, {}, { token: null }, { token: 123 },
    { token: "a".repeat(15) }, { token: "a".repeat(257) },
    { token: ` ${providerToken}` }, { token: `${providerToken} ` },
    { token: `${providerToken}\n` }, { token: `${providerToken}\t` },
    { token: `Bearer ${providerToken}` }, { token: `${providerToken}é` },
    { token: providerToken, extra: true }, { token: providerToken, [providerToken]: true },
    { token: { [providerToken]: providerToken } },
  ];
  it.each(invalidInputs)("rejects malformed/extra input without echoing supplied secrets (case %$)", async input => {
    let caught: unknown;
    try { await caller().importTrainerizeMessageKey(input as never); } catch (error) { caught = error; }
    expect(caught).toMatchObject({ code: "BAD_REQUEST", message: "Invalid receiver key input." });
    expect(JSON.stringify(caught)).not.toContain(providerToken);
    expect((caught as Error).stack).not.toContain(providerToken);
    expect(mocks.importKey).not.toHaveBeenCalled(); expect(mocks.getDb).not.toHaveBeenCalled();
  });
});
