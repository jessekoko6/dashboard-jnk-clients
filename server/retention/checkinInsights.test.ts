import { describe, expect, it } from "vitest";
import type { CheckinInsightsData } from "@shared/retention";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import {
  browserSafeInsightData,
  classificationStillRetryable,
  classifierBlockReason,
  classifierSetupMessage,
  currentGhlContactOwnerName,
  demoCheckinInsights,
  parseCheckinInsightClassification,
  shareOfAnalyzedSubmissions,
  suggestionIdeas,
  themeLabel,
} from "./checkinInsights";

const trainingAnswer = {
  promptKey: "j0kNXmQCObGQNS6lHEKZ" as const,
  text: "Fictional raw availability wording that must never become an excerpt",
};

describe("check-in insight classifier boundary", () => {
  it("keeps one valid theme per submission/theme and never retains an excerpt", () => {
    const parsed = parseCheckinInsightClassification(
      {
        themes: [
          {
            lens: "concern",
            theme: "training_adherence_logistics",
            promptKeys: [trainingAnswer.promptKey],
            confidence: "High",
            excerpt: "Short invented paraphrase",
          },
          {
            lens: "concern",
            theme: "training_adherence_logistics",
            promptKeys: [trainingAnswer.promptKey],
            confidence: "Low",
            excerpt: "Duplicate theme",
          },
          {
            lens: "working",
            theme: "training_adherence_logistics",
            promptKeys: [trainingAnswer.promptKey],
            confidence: "High",
            excerpt: "Invalid lens/theme pairing",
          },
        ],
      },
      [trainingAnswer]
    );

    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      lens: "concern",
      theme: "training_adherence_logistics",
      confidence: "High",
      excerpt: null,
    });
  });

  it("uses completed analyzed submissions rather than total theme occurrences for share", () => {
    expect(shareOfAnalyzedSubmissions(1, 1)).toBe(1);
    expect(shareOfAnalyzedSubmissions(1, 2)).toBe(0.5);
    expect(shareOfAnalyzedSubmissions(2, 0)).toBe(0);
  });

  it("labels only a current GHL Contact Owner as an owner", () => {
    expect(
      currentGhlContactOwnerName({
        sourceOwnerKind: "contact_owner",
        sourceOwnerLabel: "Fictional GHL Owner",
      })
    ).toBe("Fictional GHL Owner");
    expect(
      currentGhlContactOwnerName({
        sourceOwnerKind: "missing",
        coachOrigin: { origin: "client_tracker_baseline" },
        sourceOwnerLabel: "Fictional Tracker Label",
      })
    ).toBe("Unassigned · Head Coach review");
  });

  it("uses deterministic human-review idea arrays for both lenses", () => {
    expect(themeLabel("concern", "financial_value")).toBe("Financial value");
    expect(suggestionIdeas("concern", "financial_value")).toEqual(
      expect.arrayContaining([expect.stringMatching(/Head Coach/i)])
    );
    expect(themeLabel("working", "routine_consistency")).toBe("Routine consistency");
    expect(suggestionIdeas("working", "routine_consistency")).toEqual(
      expect.arrayContaining([expect.stringMatching(/Preserve/i)])
    );
  });
});

describe("classifier setup gate", () => {
  it("names the missing key and does not treat an empty catalog as permission to call a model", () => {
    expect(classifierBlockReason({ apiKeyPresent: false, configuredModel: "gpt-4o-mini", catalogIds: [] })).toBe("OPENAI_API_KEY");
    expect(classifierBlockReason({ apiKeyPresent: true, configuredModel: undefined, catalogIds: [] })).toBe("OPENAI_MODEL");
    expect(classifierBlockReason({ apiKeyPresent: true, configuredModel: "gpt-4o-mini", catalogIds: ["gpt-4.1-mini"] })).toBe("OPENAI_MODEL");
    expect(classifierBlockReason({ apiKeyPresent: true, configuredModel: "gpt-4o-mini", catalogIds: ["gpt-4o-mini"] })).toBeNull();
    expect(classifierBlockReason({ apiKeyPresent: true, configuredModel: undefined, catalogIds: ["gpt-6-luna"] })).toBeNull();
    expect(classifierSetupMessage("OPENAI_API_KEY")).toContain("OPENAI_API_KEY");
    expect(classifierSetupMessage("OPENAI_MODEL")).toContain("OPENAI_MODEL");
    expect(classifierSetupMessage("OPENAI_API_KEY")).not.toMatch(/answer text|survey/i);
  });

  it("stops automatic retries after three attempts", () => {
    expect(classificationStillRetryable(0)).toBe(true);
    expect(classificationStillRetryable(2)).toBe(true);
    expect(classificationStillRetryable(3)).toBe(false);
  });
});

describe("check-in insight browser API shape", () => {
  it("removes raw-answer and upstream-source properties while preserving approved Head Coach attribution fields", () => {
    const unsafe = {
      sourceStatus: {
        id: "ghl_checkin_insights",
        name: "GHL check-in feedback insights",
        status: "healthy" as const,
        lastSuccessAt: null,
        description: "Fictional safe health",
        upstreamSourceId: "fixture-source-id",
      },
      window: { startAt: "2026-10-01T00:00:00.000Z", endAt: "2026-10-02T00:00:00.000Z" },
      analyzedSubmissions: 1,
      classifiedSubmissions: 1,
      pendingSubmissions: 0,
      concerns: [
        {
          key: "training_adherence_logistics",
          label: "Training adherence and logistics",
          lens: "concern" as const,
          count: 1,
          share: 1,
          recentCount: 1,
          previousCount: 0,
          trend: "insufficient" as const,
          promptSources: ["Training struggle"],
          excerpt: "De-identified paraphrase of scheduling friction.",
          confidence: "High" as const,
          ideas: ["Human review only."],
          clients: [
            {
              clientName: "Fictional Client",
              ownerName: "Fictional Owner",
              submittedAt: "2026-10-01T12:00:00.000Z",
              promptSource: "Training struggle",
            },
          ],
          coachCounts: [{ ownerName: "Fictional Owner", count: 1 }],
          sourceSubmissionId: "fixture-source-id",
          rawAnswer: "Fictional raw answer must not cross the API boundary",
        },
      ],
      working: [],
      contextNote: "Fictional safe context.",
      sourceContactId: "fixture-source-contact",
    } as unknown as CheckinInsightsData;

    const safe = browserSafeInsightData(unsafe);
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain("fixture-source-id");
    expect(serialized).not.toContain("fixture-source-contact");
    expect(serialized).not.toContain("Fictional raw answer must not cross the API boundary");
    expect(serialized).not.toContain("De-identified paraphrase of scheduling friction.");
    expect(safe.concerns[0]?.excerpt).toBeNull();
    expect(safe.concerns[0]?.clients).toEqual([
      {
        clientName: "Fictional Client",
        ownerName: "Fictional Owner",
        submittedAt: "2026-10-01T12:00:00.000Z",
        promptSource: "Training struggle",
      },
    ]);
  });

  it("returns explicitly fictional empty demo data without clients, excerpts, or identifiers", () => {
    const demo = demoCheckinInsights(30);
    expect(demo.sourceStatus.status).toBe("demo");
    expect(demo.concerns).toEqual([]);
    expect(demo.working).toEqual([]);
    expect(demo.contextNote).toMatch(/fictional empty demo/i);
    const serialized = JSON.stringify(demo);
    expect(serialized).not.toContain("clients");
    expect(serialized).not.toContain("excerpt");
    expect(serialized).not.toContain("sourceSubmissionId");
  });
});

describe("check-in insight access", () => {
  const anonymousContext = { user: null } as TrpcContext;

  it("allows fictional demo access but denies unauthenticated live Insights before any source query", async () => {
    const caller = appRouter.createCaller(anonymousContext);
    await expect(caller.retention.insights({ mode: "demo", windowDays: 30 })).resolves.toMatchObject({
      sourceStatus: { status: "demo" },
      concerns: [],
      working: [],
    });
    await expect(caller.retention.insights({ mode: "live", windowDays: 30 })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
});
