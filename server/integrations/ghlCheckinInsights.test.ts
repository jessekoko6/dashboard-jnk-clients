import { describe, expect, it } from "vitest";
import {
  CHECKIN_INSIGHT_PROMPTS,
  GhlCheckinInsightReadError,
  extractAllowedFreeTextAnswers,
  readGhlCheckinInsightSubmissions,
} from "./ghlCheckinInsights";
import { APPROVED_GHL_SURVEY_IDS } from "./ghlSurveys";

const [BIWEEKLY, WEEKLY, LONG_TERM] = APPROVED_GHL_SURVEY_IDS;
const [TRAINING, NUTRITION, UPCOMING, SUPPORT, TRAINING_WIN, NUTRITION_WIN, NON_SCALE] = Object.keys(
  CHECKIN_INSIGHT_PROMPTS
);

function page(submissions: unknown[], total = submissions.length) {
  return {
    submissions,
    meta: { total, currentPage: 1, nextPage: null },
  };
}

describe("GHL check-in insight text boundary", () => {
  it("admits only the seven written prompt IDs and rejects PII, choices, numeric, and button values", () => {
    const answers = extractAllowedFreeTextAnswers({
      email: "fixture-private@example.invalid",
      phone: "+1 555 010 0000",
      answers: [
        { fieldId: TRAINING, answer: "Fictional schedule conflict" },
        { fieldId: NUTRITION, answer: "Choice value", inputType: "radio" },
        { fieldId: UPCOMING, answer: "Choice value", questionType: "dropdown" },
        { fieldId: SUPPORT, answer: 24 },
        { fieldId: TRAINING_WIN, answer: ["not scalar"] },
        { fieldId: NUTRITION_WIN, answer: "Clicked", type: "button" },
        { fieldId: NON_SCALE, answer: "Selected", answerType: "checkbox" },
        { fieldId: "unapproved-field", answer: "Not eligible" },
      ],
    });

    expect(answers.map(answer => answer.promptKey)).toEqual([TRAINING]);
    const serialized = JSON.stringify(answers);
    expect(serialized).not.toContain("fixture-private@example.invalid");
    expect(serialized).not.toContain("555 010");
  });

  it("reads only allowlisted free text from the verified GHL others container", () => {
    const answers = extractAllowedFreeTextAnswers({
      others: {
        [TRAINING]: "Fictional written training constraint",
        [NUTRITION_WIN]: "Fictional written nutrition win",
        [SUPPORT]: "8",
        full_name: "Fictional private name",
        email: "fixture-private@example.invalid",
        phone: "+1 555 010 0000",
        iH8AA6Dqh61fBWcqiui8: ["button-like step selection"],
        VozAglknZDpmDvfrONA1: "8",
      },
    });

    expect(answers).toEqual([
      { promptKey: TRAINING, text: "Fictional written training constraint" },
      { promptKey: NUTRITION_WIN, text: "Fictional written nutrition win" },
    ]);
    const serialized = JSON.stringify(answers);
    expect(serialized).not.toContain("Fictional private name");
    expect(serialized).not.toContain("fixture-private@example.invalid");
    expect(serialized).not.toContain("555 010");
    expect(serialized).not.toContain("button-like step selection");
    expect(serialized).not.toContain('"8"');
  });

  it("fails closed when duplicate upstream submission coverage appears across approved surveys", async () => {
    await expect(
      readGhlCheckinInsightSubmissions(
        { startAt: "2026-10-01", endAt: "2026-10-02" },
        async request =>
          page([
            {
              id: "fixture-duplicate-submission",
              contactId: "fixture-contact",
              surveyId: request.surveyId,
              createdAt: "2026-10-01T12:00:00.000Z",
              answers: [{ fieldId: TRAINING, answer: "Fictional availability issue" }],
            },
          ])
      )
    ).rejects.toBeInstanceOf(GhlCheckinInsightReadError);
  });

  it("never requests a form outside the approved three-form scope", async () => {
    const requested: string[] = [];
    await readGhlCheckinInsightSubmissions(
      { startAt: "2026-10-01", endAt: "2026-10-02" },
      async request => {
        requested.push(request.surveyId);
        return page([]);
      }
    );
    expect(requested).toEqual([BIWEEKLY, WEEKLY, LONG_TERM]);
  });
});
