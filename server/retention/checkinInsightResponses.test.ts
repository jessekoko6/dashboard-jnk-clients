import { describe, expect, it } from "vitest";
import type { CheckinInsightsData } from "@shared/retention";
import {
  CHECKIN_INSIGHT_PROMPTS,
  type CheckinInsightPromptKey,
  type TransientCheckinAnswer,
} from "../integrations/ghlCheckinInsights";
import { appRouter } from "../routers";
import {
  approvedResponseRowsForPersistence,
  approvedResponsesForTheme,
  browserSafeInsightData,
  demoCheckinInsights,
} from "./checkinInsights";

describe("approved check-in response evidence", () => {
  it("persists and associates fixture text only for the matching submission and approved theme prompt", () => {
    const [allowedKey, otherAllowedKey] = Object.keys(
      CHECKIN_INSIGHT_PROMPTS
    ) as CheckinInsightPromptKey[];
    if (!allowedKey || !otherAllowedKey) throw new Error("Expected approved prompt fixtures.");

    const persisted = approvedResponseRowsForPersistence("fixture-submission", [
      { promptKey: allowedKey, text: "fixture exact approved response" },
      { promptKey: allowedKey, text: "fixture duplicate replay response" },
      {
        promptKey: "fixture-unapproved-prompt" as CheckinInsightPromptKey,
        text: "fixture unapproved response",
      },
    ] as TransientCheckinAnswer[]);

    expect(persisted).toEqual([
      {
        submissionId: "fixture-submission",
        promptKey: allowedKey,
        responseText: "fixture exact approved response",
      },
    ]);

    const associated = approvedResponsesForTheme("fixture-submission", [allowedKey], [
      ...persisted,
      {
        submissionId: "fixture-other-submission",
        promptKey: allowedKey,
        responseText: "fixture cross-submission response",
      },
      {
        submissionId: "fixture-submission",
        promptKey: otherAllowedKey,
        responseText: "fixture wrong-theme-prompt response",
      },
    ]);

    expect(associated).toEqual([
      {
        promptSource: CHECKIN_INSIGHT_PROMPTS[allowedKey],
        responseText: "fixture exact approved response",
      },
    ]);
  });

  it("retains the explicitly allowed response pair only under client attribution and removes IDs and unrelated fields", () => {
    const unsafe = {
      sourceStatus: {
        id: "fixture-source",
        name: "Fixture source",
        status: "healthy" as const,
        lastSuccessAt: null,
        description: "Fixture source description",
        sourceSubmissionId: "fixture-source-status-id",
      },
      window: { startAt: "2026-01-01T00:00:00.000Z", endAt: "2026-01-02T00:00:00.000Z" },
      analyzedSubmissions: 1,
      classifiedSubmissions: 1,
      pendingSubmissions: 0,
      concerns: [
        {
          key: "fixture-theme",
          label: "Fixture theme",
          lens: "concern" as const,
          count: 1,
          share: 1,
          recentCount: 1,
          previousCount: 0,
          trend: "flat" as const,
          promptSources: ["Fixture approved prompt"],
          excerpt: "fixture excerpt",
          confidence: "High" as const,
          ideas: ["Fixture idea"],
          clients: [
            {
              clientName: "Fixture client",
              ownerName: "Fixture owner",
              submittedAt: "2026-01-01T00:00:00.000Z",
              promptSource: "Fixture approved prompt",
              responses: [
                {
                  promptSource: "Fixture approved prompt",
                  responseText: "fixture exact approved response",
                  sourceSubmissionId: "fixture-response-source-id",
                  rawUnrelated: "fixture response raw unrelated",
                },
              ],
              sourceSubmissionId: "fixture-client-source-id",
              rawUnrelated: "fixture client raw unrelated",
            },
          ],
          coachCounts: [{ ownerName: "Fixture owner", count: 1 }],
          sourceSubmissionId: "fixture-theme-source-id",
          rawAnswer: "fixture theme raw unrelated",
        },
      ],
      working: [],
      contextNote: "Fixture context",
      sourceContactId: "fixture-contact-source-id",
    } as unknown as CheckinInsightsData;

    const safe = browserSafeInsightData(unsafe);
    expect(safe.concerns[0]?.clients).toEqual([
      {
        clientName: "Fixture client",
        ownerName: "Fixture owner",
        submittedAt: "2026-01-01T00:00:00.000Z",
        promptSource: "Fixture approved prompt",
        responses: [
          {
            promptSource: "Fixture approved prompt",
            responseText: "fixture exact approved response",
          },
        ],
      },
    ]);

    const serialized = JSON.stringify(safe);
    expect(serialized).toContain("fixture exact approved response");
    for (const forbidden of [
      "fixture-source-status-id",
      "fixture-response-source-id",
      "fixture-client-source-id",
      "fixture-theme-source-id",
      "fixture-contact-source-id",
      "fixture response raw unrelated",
      "fixture client raw unrelated",
      "fixture theme raw unrelated",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("excludes response text from the fictional demo payload", () => {
    const demo = demoCheckinInsights(30);
    expect(demo.sourceStatus.status).toBe("demo");
    expect(demo.concerns).toEqual([]);
    expect(demo.working).toEqual([]);
    expect(JSON.stringify(demo)).not.toContain("responseText");
    expect(JSON.stringify(demo)).not.toContain("fixture exact approved response");
  });

  it("denies unauthenticated live insight access before data retrieval", async () => {
    const caller = appRouter.createCaller({ user: null } as never);
    await expect(
      caller.retention.insights({ mode: "live", windowDays: 30 })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
