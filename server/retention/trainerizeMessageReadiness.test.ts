import { describe, expect, it } from "vitest";
import { trainerizeMessageReadiness } from "./trainerizeMessages";

const empty = { queued: 0, processed: 0, ignored: 0, review: 0, failed: 0 };
describe("Trainerize receiver readiness is not a delivery promise", () => {
  it("never claims verified text for ignored-only receipt history", () => {
    expect(trainerizeMessageReadiness(true, { ...empty, ignored: 3 }, false)).toBe("received_excluded");
  });
  it("requires a processed receipt as well as a count", () => {
    expect(trainerizeMessageReadiness(true, { ...empty, processed: 1 }, false)).not.toBe("receiving");
    expect(trainerizeMessageReadiness(true, { ...empty, processed: 1 }, true)).toBe("receiving");
  });
  it("does not inherit earlier delivery after a key is rotated", () => {
    expect(trainerizeMessageReadiness(true, { ...empty, processed: 10 }, true, false)).toBe("awaiting_first_event");
  });
  it("keeps waiting, key, queue and verification error states distinct", () => {
    expect(trainerizeMessageReadiness(false, empty, false)).toBe("awaiting_key");
    expect(trainerizeMessageReadiness(true, empty, false)).toBe("awaiting_first_event");
    expect(trainerizeMessageReadiness(true, { ...empty, queued: 1 }, false)).toBe("processing");
    expect(trainerizeMessageReadiness(true, { ...empty, failed: 1 }, false)).toBe("needs_review");
  });
});
