import { and, desc, eq } from "drizzle-orm";
import {
  retentionCheckinInsightResponses,
  retentionCheckinInsightSubmissions,
  retentionCheckinInsightThemes,
  retentionClients,
  retentionClientSourceIds,
} from "../../drizzle/schema";
import { getDb } from "../db";
import {
  CHECKIN_INSIGHT_PROMPTS,
  type CheckinInsightPromptKey,
} from "../integrations/ghlCheckinInsights";
import {
  currentGhlContactOwnerName,
  isCurrentActiveGhlDashboardClient,
} from "./checkinInsights";

export const GHL_REPORT_LOCATION_ID = "sTATGdVMRKSG0iclq2nb" as const;
export const PROGRAM_SUPPORT_COMMUNICATION_THEME =
  "program_support_communication" as const;

const GHL_APP_URL = "https://app.gohighlevel.com";

const weeklyQuestions = {
  j0kNXmQCObGQNS6lHEKZ:
    "Did you struggle with anything training-related this week? If so, describe it below:",
  aOTMqHKYx4Cu7vaPzLfp:
    "Did you struggle with anything specific nutrition-related this week? If so, please describe below:",
  S7uZsRAnWav6LYylc5s8:
    "Do you forsee any challenges or anything you need to plan for this week? (social events,travel vacation etc)",
  wpNLkJQvS7MP8eGLmNU2:
    "Do you feel like there is anything missing from your program? How else can I help?",
  oI4K3UF8HFAdNdskhlfc: "Training win(s) for the week:",
  s6jnmtX8W1DhIqItbw9L: "Nutrition win(s) for the week:",
  aUwJ3WcdfOgvTImNbDzI: "Biggest non scale victories this week?",
} as const satisfies Record<CheckinInsightPromptKey, string>;

const biweeklyQuestions = {
  j0kNXmQCObGQNS6lHEKZ:
    "Did you struggle with anything training-related these past week? If so, describe it below:",
  aOTMqHKYx4Cu7vaPzLfp:
    "Did you struggle with anything specific nutrition-related this week? If so, please describe below:",
  S7uZsRAnWav6LYylc5s8:
    "Do you forsee any challenges or anything you need to plan for these upcoming weeks? (social events,travel vacation etc)",
  wpNLkJQvS7MP8eGLmNU2:
    "Do you feel like there is anything missing from your program? How else can I help?",
  oI4K3UF8HFAdNdskhlfc: "Training win(s) for the past 2 weeks:",
  s6jnmtX8W1DhIqItbw9L: "Nutrition win(s) for the weeks:",
  aUwJ3WcdfOgvTImNbDzI: "Biggest non scale victories the past 2 weeks?",
} as const satisfies Record<CheckinInsightPromptKey, string>;

/** Literal form wording from the three approved public check-in forms. */
export const PROGRAM_SUPPORT_COMMUNICATION_FORMS = {
  "6ZP86gKH2fzZ1K1ijBHM": {
    name: "Weekly check-in",
    questions: weeklyQuestions,
  },
  sbZ92lskISzzgIpTNBAs: {
    name: "Biweekly check-in",
    questions: biweeklyQuestions,
  },
  LCAGRctakc2OvaUUhXm1: {
    name: "Weekly check-in with long-term goals",
    questions: weeklyQuestions,
  },
} as const;

type ApprovedSurveyId = keyof typeof PROGRAM_SUPPORT_COMMUNICATION_FORMS;

type ReportQueryRow = {
  themeId: string;
  themeLens: string;
  theme: string;
  themePromptKeys: unknown;
  submissionId: string;
  sourceSubmissionId: string;
  surveyId: string;
  submittedAt: Date;
  submissionStatus: string;
  clientName: string;
  clientEligibility: string;
  clientSourceSnapshot: unknown;
  ghlContactId: string;
  responseId: string;
  responsePromptKey: string;
  responseText: string;
};

export type ProgramSupportCommunicationReportEntry = {
  clientName: string;
  ownerName: string;
  formName: string;
  submittedAt: Date;
  questionText: string;
  responseText: string;
  sourceSubmissionId: string;
  ghlContactReviewUrl: string;
  surveyBuilderUrl: string;
};

function isApprovedSurveyId(value: string): value is ApprovedSurveyId {
  return Object.hasOwn(PROGRAM_SUPPORT_COMMUNICATION_FORMS, value);
}

function themeApprovedPromptKeys(value: unknown): CheckinInsightPromptKey[] {
  if (!Array.isArray(value)) return [];
  const approved = new Set<CheckinInsightPromptKey>();
  for (const key of value) {
    if (
      typeof key === "string" &&
      Object.hasOwn(CHECKIN_INSIGHT_PROMPTS, key)
    ) {
      approved.add(key as CheckinInsightPromptKey);
    }
  }
  return [...approved];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function contactReviewUrl(contactId: string): string {
  return `${GHL_APP_URL}/v2/location/${GHL_REPORT_LOCATION_ID}/contacts/detail/${encodeURIComponent(
    contactId
  )}`;
}

function surveyBuilderUrl(surveyId: ApprovedSurveyId): string {
  // This is the existing, verified GHL Survey Builder route in this location.
  // HighLevel does not document a durable URL that targets one submission row,
  // so the report intentionally does not manufacture a second direct-link URL.
  return `${GHL_APP_URL}/v2/location/${GHL_REPORT_LOCATION_ID}/survey-builder-v2/${encodeURIComponent(
    surveyId
  )}`;
}

/**
 * Reduces protected query rows to report entries. The response is accepted only
 * when its exact allowlisted prompt key was approved on this specific classified
 * Program Support or Communication theme row.
 */
export function programSupportCommunicationReportEntries(
  rows: readonly ReportQueryRow[]
): ProgramSupportCommunicationReportEntry[] {
  const bySubmissionAndPrompt = new Map<
    string,
    ProgramSupportCommunicationReportEntry
  >();

  for (const row of rows) {
    if (
      row.themeLens !== "concern" ||
      row.theme !== PROGRAM_SUPPORT_COMMUNICATION_THEME ||
      row.submissionStatus !== "classified" ||
      !isCurrentActiveGhlDashboardClient({
        eligibility: row.clientEligibility as "active",
        sourceSnapshot: row.clientSourceSnapshot,
      }) ||
      !isApprovedSurveyId(row.surveyId) ||
      !row.responseText
    ) {
      continue;
    }

    const approvedPromptKeys = themeApprovedPromptKeys(row.themePromptKeys);
    if (
      !approvedPromptKeys.includes(
        row.responsePromptKey as CheckinInsightPromptKey
      )
    ) {
      continue;
    }

    const promptKey = row.responsePromptKey as CheckinInsightPromptKey;
    const form = PROGRAM_SUPPORT_COMMUNICATION_FORMS[row.surveyId];
    const questionText = form.questions[promptKey];
    if (!questionText) continue;

    const entry: ProgramSupportCommunicationReportEntry = {
      clientName: row.clientName,
      ownerName: currentGhlContactOwnerName(row.clientSourceSnapshot),
      formName: form.name,
      submittedAt: row.submittedAt,
      questionText,
      responseText: row.responseText,
      sourceSubmissionId: row.sourceSubmissionId,
      // The contact ID is intentionally used only inside this authenticated GHL
      // contact-review destination, never emitted as a display field.
      ghlContactReviewUrl: contactReviewUrl(row.ghlContactId),
      surveyBuilderUrl: surveyBuilderUrl(row.surveyId),
    };
    const key = `${row.submissionId}\u0000${promptKey}`;
    const existing = bySubmissionAndPrompt.get(key);
    // A client should have one current GHL source ID. If source reconciliation
    // temporarily produces more than one row, choose one deterministically
    // rather than duplicate an exact response in this report.
    if (
      !existing ||
      compareText(entry.ghlContactReviewUrl, existing.ghlContactReviewUrl) < 0
    ) {
      bySubmissionAndPrompt.set(key, entry);
    }
  }

  return [...bySubmissionAndPrompt.values()].sort(
    (left, right) =>
      right.submittedAt.getTime() - left.submittedAt.getTime() ||
      compareText(left.clientName, right.clientName) ||
      compareText(left.sourceSubmissionId, right.sourceSubmissionId) ||
      compareText(left.questionText, right.questionText)
  );
}

function markdownInline(value: string): string {
  return value.replace(/([\\`*_{}\[\]<>()#+.!|])/g, "\\$1");
}

function fencedResponse(value: string): string {
  const longestBacktickRun = Math.max(
    0,
    ...Array.from(value.matchAll(/`+/g), match => match[0].length)
  );
  const fence = "`".repeat(Math.max(3, longestBacktickRun + 1));
  return `${fence}text\n${value}\n${fence}`;
}

function formatCentralTime(value: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(value);
}

/** Renders a fresh authenticated report. It never writes a local Markdown file. */
export function renderProgramSupportCommunicationReport(
  entries: readonly ProgramSupportCommunicationReportEntry[]
): string {
  const sortedEntries = [...entries].sort(
    (left, right) =>
      right.submittedAt.getTime() - left.submittedAt.getTime() ||
      compareText(left.clientName, right.clientName) ||
      compareText(left.sourceSubmissionId, right.sourceSubmissionId) ||
      compareText(left.questionText, right.questionText)
  );
  const lines = [
    "# Program Support or Communication — Head Coach Review",
    "",
    "This live, read-only review is generated from the protected Insights database each time an authenticated Head Coach opens it.",
    "",
    "**Ordering:** newest submission first and oldest submission last. Ties are ordered by client display name, then source submission reference.",
    "",
    "## Usage",
    "",
    "Use the GHL client-record link for authenticated contact review and the form-specific Builder or Submissions links to review the exact approved survey. HighLevel documents opening an individual response from the form-level Submissions view, but does not document a stable direct URL for an individual submission. Use the source submission reference to locate that response in the linked form-level Submissions view.",
    "",
    "## Matching entries",
    "",
  ];

  if (!sortedEntries.length) {
    lines.push("No currently classified matching entries were found.", "");
    return lines.join("\n");
  }

  for (const [index, entry] of sortedEntries.entries()) {
    lines.push(
      `### ${index + 1}. ${formatCentralTime(entry.submittedAt)} — ${markdownInline(entry.clientName)}`,
      "",
      `- **Client:** ${markdownInline(entry.clientName)}`,
      `- **Current GHL owner:** ${markdownInline(entry.ownerName)}`,
      `- **Form:** ${markdownInline(entry.formName)}`,
      `- **Submitted (Central Time):** ${formatCentralTime(entry.submittedAt)}`,
      `- **GHL client record:** [Open authenticated contact-review link](${entry.ghlContactReviewUrl})`,
      `- **Survey review:** [Open this survey in GHL Builder](${entry.surveyBuilderUrl}) — select **Submissions**, then match the client and timestamp above.`,
      `- **Source submission reference:** \`${entry.sourceSubmissionId.replace(/`/g, "\\`")}\``,
      "",
      "**Approved form question**",
      "",
      `> ${entry.questionText}`,
      "",
      "**Exact matching allowlisted response**",
      "",
      fencedResponse(entry.responseText),
      ""
    );
  }

  return lines.join("\n");
}

/**
 * Reads only classified Program Support or Communication evidence for current,
 * active dashboard clients, then renders the canonical live Markdown document.
 */
export async function generateProgramSupportCommunicationReport(): Promise<string> {
  const db = await getDb();
  if (!db) throw new Error("Report data is unavailable.");

  const rows: ReportQueryRow[] = await db
    .select({
      themeId: retentionCheckinInsightThemes.id,
      themeLens: retentionCheckinInsightThemes.lens,
      theme: retentionCheckinInsightThemes.theme,
      themePromptKeys: retentionCheckinInsightThemes.promptKeys,
      submissionId: retentionCheckinInsightSubmissions.id,
      sourceSubmissionId: retentionCheckinInsightSubmissions.sourceSubmissionId,
      surveyId: retentionCheckinInsightSubmissions.surveyId,
      submittedAt: retentionCheckinInsightSubmissions.submittedAt,
      submissionStatus: retentionCheckinInsightSubmissions.status,
      clientName: retentionClients.displayName,
      clientEligibility: retentionClients.eligibility,
      clientSourceSnapshot: retentionClients.sourceSnapshot,
      ghlContactId: retentionClientSourceIds.externalId,
      responseId: retentionCheckinInsightResponses.id,
      responsePromptKey: retentionCheckinInsightResponses.promptKey,
      responseText: retentionCheckinInsightResponses.responseText,
    })
    .from(retentionCheckinInsightThemes)
    .innerJoin(
      retentionCheckinInsightSubmissions,
      eq(
        retentionCheckinInsightSubmissions.id,
        retentionCheckinInsightThemes.submissionId
      )
    )
    .innerJoin(
      retentionCheckinInsightResponses,
      eq(
        retentionCheckinInsightResponses.submissionId,
        retentionCheckinInsightSubmissions.id
      )
    )
    .innerJoin(
      retentionClients,
      eq(retentionClients.id, retentionCheckinInsightSubmissions.clientId)
    )
    .innerJoin(
      retentionClientSourceIds,
      and(
        eq(retentionClientSourceIds.clientId, retentionClients.id),
        eq(retentionClientSourceIds.source, "ghl")
      )
    )
    .where(
      and(
        eq(retentionCheckinInsightThemes.lens, "concern"),
        eq(
          retentionCheckinInsightThemes.theme,
          PROGRAM_SUPPORT_COMMUNICATION_THEME
        ),
        eq(retentionCheckinInsightSubmissions.status, "classified")
      )
    )
    .orderBy(desc(retentionCheckinInsightSubmissions.submittedAt));

  return renderProgramSupportCommunicationReport(
    programSupportCommunicationReportEntries(rows)
  );
}
