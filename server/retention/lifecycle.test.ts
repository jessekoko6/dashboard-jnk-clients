import { describe, expect, it } from "vitest";
import {
  assessCurrentEpisode,
  effectiveFollowUpDue,
  fairCursorPage,
  hasEpisodeStoppingIntervention,
  hasManualFollowUpOverride,
  parseLifecycleOverride,
} from "./lifecycle";

const at = (value: string) => new Date(`${value}T05:00:00.000Z`);

describe("retention lifecycle cursor", () => {
  it("wraps an ascending bounded page instead of repeatedly selecting the newest rows", () => {
    const page = fairCursorPage({
      afterCursor: [{ id: "c" }, { id: "d" }],
      wrapped: [{ id: "a" }, { id: "b" }],
      limit: 3,
    });

    expect(page.items.map(item => item.id)).toEqual(["c", "d", "a"]);
    expect(page.nextCursor).toBe("a");
  });
});

describe("retention lifecycle manual follow-up override", () => {
  it("preserves an explicit manual date rather than substituting the automatic date", () => {
    const override = parseLifecycleOverride({
      manualFollowUpDue: "2026-11-10T05:00:00.000Z",
    });

    expect(hasManualFollowUpOverride(override)).toBe(true);
    expect(effectiveFollowUpDue(at("2026-11-01"), override)?.toISOString()).toBe(
      "2026-11-10T05:00:00.000Z"
    );
  });

  it("preserves a coach's explicit null deadline across automatic reassessment", () => {
    const override = parseLifecycleOverride({ manualFollowUpDue: null });

    expect(hasManualFollowUpOverride(override)).toBe(true);
    expect(effectiveFollowUpDue(at("2026-11-01"), override)).toBeNull();
  });
});

describe("retention lifecycle after human resolution", () => {
  it("opens a new episode for two new misses, without reusing an old confirmed complaint", () => {
    const result = assessCurrentEpisode({
      caseStatus: "Resolved",
      requestedSpace: false,
      resolvedAt: at("2026-10-01"),
      cycles: [
        { dueAt: at("2026-10-22"), status: "missed" },
        { dueAt: at("2026-10-15"), status: "missed" },
        { dueAt: at("2026-09-24"), status: "missed" },
      ],
      evidence: [
        {
          type: "cancellation_intent",
          confirmed: true,
          at: at("2026-09-25"),
          summary: "Old concern that was resolved.",
        },
      ],
      interventions: [{ kind: "response", at: at("2026-09-26") }],
      confirmedIntent: "Client said they intend to cancel.",
      cadence: "weekly",
    });

    expect(result.opensNewEpisode).toBe(true);
    expect(result.assessment.riskLevel).toBe("YELLOW");
    expect(result.evidence).toEqual([]);
    expect(result.cycles).toHaveLength(2);
  });

  it("does not reopen a resolved case for one new miss", () => {
    const result = assessCurrentEpisode({
      caseStatus: "Resolved",
      requestedSpace: false,
      resolvedAt: at("2026-10-01"),
      cycles: [{ dueAt: at("2026-10-15"), status: "missed" }],
      evidence: [],
      interventions: [],
      cadence: "weekly",
    });

    expect(result.opensNewEpisode).toBe(false);
    expect(result.assessment.riskLevel).toBe("GREEN");
  });

  it("does not let a historical response stop tasks in a newer episode", () => {
    const episodeStartedAt = at("2026-10-20");
    expect(
      hasEpisodeStoppingIntervention(
        [{ kind: "response", at: at("2026-10-05") }],
        episodeStartedAt
      )
    ).toBe(false);
    expect(
      hasEpisodeStoppingIntervention(
        [{ kind: "response", at: at("2026-10-21") }],
        episodeStartedAt
      )
    ).toBe(true);
  });
});
