import { describe, expect, it } from "vitest";
import {
  programSupportCommunicationReportEntries,
  renderProgramSupportCommunicationReport,
} from "./supportCommunicationReport";

type SourceRow = Parameters<
  typeof programSupportCommunicationReportEntries
>[0][number];

function sourceRow(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    themeId: "theme-support",
    themeLens: "concern",
    theme: "program_support_communication",
    themePromptKeys: ["wpNLkJQvS7MP8eGLmNU2"],
    submissionId: "submission-1",
    sourceSubmissionId: "source-submission-1",
    surveyId: "6ZP86gKH2fzZ1K1ijBHM",
    submittedAt: new Date("2026-01-15T18:30:00.000Z"),
    submissionStatus: "classified",
    clientName: "Synthetic Client",
    clientEligibility: "active",
    clientSourceSnapshot: {
      source: "ghl",
      rosterPresent: true,
      sourceOwnerKind: "contact_owner",
      sourceOwnerLabel: "Synthetic Owner",
    },
    ghlContactId: "synthetic-contact-id",
    responseId: "response-1",
    responsePromptKey: "wpNLkJQvS7MP8eGLmNU2",
    responseText: "Synthetic exact approved support response.",
    ...overrides,
  };
}

describe("Program Support or Communication live report", () => {
  it("renders only classified current active Program Support concern evidence", () => {
    const entries = programSupportCommunicationReportEntries([
      sourceRow(),
      sourceRow({
        themeId: "theme-other",
        theme: "nutrition_adherence_meal_planning",
        submissionId: "submission-other-theme",
        sourceSubmissionId: "source-other-theme",
        responseId: "response-other-theme",
        responseText: "must not be rendered from another concern theme",
      }),
      sourceRow({
        themeId: "theme-working",
        themeLens: "working",
        submissionId: "submission-working",
        sourceSubmissionId: "source-working",
        responseId: "response-working",
        responseText: "must not be rendered from a working theme",
      }),
      sourceRow({
        themeId: "theme-inactive",
        submissionId: "submission-inactive",
        sourceSubmissionId: "source-inactive",
        responseId: "response-inactive",
        clientEligibility: "paused",
        responseText: "must not be rendered for an inactive client",
      }),
    ]);

    const markdown = renderProgramSupportCommunicationReport(entries);
    expect(entries).toHaveLength(1);
    expect(markdown).toContain("Synthetic exact approved support response.");
    expect(markdown).not.toContain("must not be rendered");
    expect(markdown.match(/synthetic-contact-id/g)).toHaveLength(1);
    expect(markdown).toContain(
      "[Open authenticated contact-review link](https://app.gohighlevel.com/v2/location/sTATGdVMRKSG0iclq2nb/contacts/detail/synthetic-contact-id)"
    );
    expect(markdown).toContain(
      "[Open this survey in GHL Builder](https://app.gohighlevel.com/v2/location/sTATGdVMRKSG0iclq2nb/survey-builder-v2/6ZP86gKH2fzZ1K1ijBHM)"
    );
  });

  it("sorts submissions newest to oldest with deterministic client and source-reference ties", () => {
    const entries = programSupportCommunicationReportEntries([
      sourceRow({
        submissionId: "submission-newest",
        sourceSubmissionId: "source-newest",
        responseId: "response-newest",
        clientName: "Later Client",
        submittedAt: new Date("2026-02-01T18:00:00.000Z"),
        responseText: "newest response",
      }),
      sourceRow({
        submissionId: "submission-tie-b",
        sourceSubmissionId: "source-b",
        responseId: "response-tie-b",
        clientName: "Alpha Client",
        submittedAt: new Date("2026-01-01T18:00:00.000Z"),
        responseText: "same time source b",
      }),
      sourceRow({
        submissionId: "submission-oldest",
        sourceSubmissionId: "source-oldest",
        responseId: "response-oldest",
        clientName: "Earlier Client",
        submittedAt: new Date("2025-12-31T18:00:00.000Z"),
        responseText: "oldest response",
      }),
      sourceRow({
        submissionId: "submission-tie-a",
        sourceSubmissionId: "source-a",
        responseId: "response-tie-a",
        clientName: "Alpha Client",
        submittedAt: new Date("2026-01-01T18:00:00.000Z"),
        responseText: "same time source a",
      }),
    ]);

    expect(entries.map(entry => entry.responseText)).toEqual([
      "newest response",
      "same time source a",
      "same time source b",
      "oldest response",
    ]);

    const markdown = renderProgramSupportCommunicationReport(entries);
    expect(markdown).toContain(
      "**Ordering:** newest submission first and oldest submission last. Ties are ordered by client display name, then source submission reference."
    );
    expect(markdown.indexOf("newest response")).toBeLessThan(
      markdown.indexOf("oldest response")
    );
  });

  it("uses the literal form question and renders response text only for the matching theme-approved key", () => {
    const entries = programSupportCommunicationReportEntries([
      sourceRow({
        themePromptKeys: ["wpNLkJQvS7MP8eGLmNU2"],
        responsePromptKey: "wpNLkJQvS7MP8eGLmNU2",
        responseText: "included exact response",
      }),
      sourceRow({
        submissionId: "submission-allowed-but-unapproved-for-theme",
        sourceSubmissionId: "source-allowed-but-unapproved-for-theme",
        responseId: "response-allowed-but-unapproved-for-theme",
        themePromptKeys: ["wpNLkJQvS7MP8eGLmNU2"],
        responsePromptKey: "j0kNXmQCObGQNS6lHEKZ",
        responseText: "excluded approved key that this theme did not approve",
      }),
      sourceRow({
        submissionId: "submission-unapproved-key",
        sourceSubmissionId: "source-unapproved-key",
        responseId: "response-unapproved-key",
        themePromptKeys: ["unapproved-prompt-key"],
        responsePromptKey: "unapproved-prompt-key",
        responseText: "excluded unapproved prompt response",
      }),
    ]);

    const markdown = renderProgramSupportCommunicationReport(entries);
    expect(entries).toHaveLength(1);
    expect(markdown).toContain(
      "Do you feel like there is anything missing from your program? How else can I help?"
    );
    expect(markdown).toContain("included exact response");
    expect(markdown).not.toContain(
      "excluded approved key that this theme did not approve"
    );
    expect(markdown).not.toContain("excluded unapproved prompt response");
  });
});
