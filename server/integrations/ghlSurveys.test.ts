import { describe, expect, it } from "vitest";
import {
  APPROVED_GHL_SURVEY_IDS,
  GHL_SURVEY_LOCATION_ID,
  GhlSurveyReadError,
  readGhlSurveyCompletions,
  type GhlSurveyPageRequest,
} from "./ghlSurveys";

const WEEKLY_SURVEY = APPROVED_GHL_SURVEY_IDS[1];

function rawSubmission(
  id: string,
  createdAt: string,
  surveyId: string = WEEKLY_SURVEY
) {
  return {
    id,
    contactId: `contact-${id}`,
    surveyId,
    createdAt,
    // These representative upstream fields must never cross the adapter boundary.
    name: "Private client name",
    email: "private@example.invalid",
    others: { freeformAnswer: "private survey response" },
  };
}

function page(
  submissions: unknown[],
  total: number,
  currentPage: number,
  nextPage: number | null
) {
  return { submissions, meta: { total, currentPage, nextPage } };
}

describe("read-only GHL survey submissions", () => {
  it("uses fixed location/form scope, establishes every page, and strips all answer/PII fields", async () => {
    const requests: GhlSurveyPageRequest[] = [];
    const result = await readGhlSurveyCompletions(
      {
        startAt: "2026-10-01",
        endAt: "2026-10-29",
        surveyIds: [WEEKLY_SURVEY],
      },
      async request => {
        requests.push(request);
        if (request.page === 1) {
          return page(
            Array.from({ length: 100 }, (_, index) =>
              rawSubmission(`first-${index}`, "2026-10-10T12:00:00.000Z")
            ),
            101,
            1,
            2
          );
        }
        return page(
          [rawSubmission("last", "2026-10-29T23:59:59.000Z")],
          101,
          2,
          null
        );
      }
    );

    expect(requests.map(request => request.page)).toEqual([1, 2]);
    expect(requests.every(request => request.limit === 100)).toBe(true);
    expect(
      requests.every(request => request.locationId === GHL_SURVEY_LOCATION_ID)
    ).toBe(true);
    expect(requests.every(request => request.surveyId === WEEKLY_SURVEY)).toBe(
      true
    );
    expect(result.coverageComplete).toBe(true);
    expect(result.coverage).toEqual([
      { surveyId: WEEKLY_SURVEY, total: 101, pages: 2 },
    ]);
    expect(result.submissions).toHaveLength(101);
    expect(result.submissions[0]).toEqual({
      id: "first-0",
      contactId: "contact-first-0",
      surveyId: WEEKLY_SURVEY,
      createdAt: "2026-10-10T12:00:00.000Z",
    });
    expect(Object.keys(result.submissions[0]!)).toEqual([
      "id",
      "contactId",
      "surveyId",
      "createdAt",
    ]);
  });

  it("rejects a form outside the explicit allowlist before any API request", async () => {
    let called = false;
    await expect(
      readGhlSurveyCompletions(
        {
          startAt: "2026-10-01",
          endAt: "2026-10-29",
          surveyIds: ["unapproved-form"],
        },
        async () => {
          called = true;
          return page([], 0, 1, null);
        }
      )
    ).rejects.toBeInstanceOf(GhlSurveyReadError);
    expect(called).toBe(false);
  });

  it("fails closed on a wrong form, out-of-window timestamp, or incomplete metadata", async () => {
    const base = {
      startAt: "2026-10-01",
      endAt: "2026-10-29",
      surveyIds: [WEEKLY_SURVEY],
    };

    await expect(
      readGhlSurveyCompletions(base, async () =>
        page(
          [
            rawSubmission(
              "wrong-form",
              "2026-10-10T12:00:00.000Z",
              APPROVED_GHL_SURVEY_IDS[0]
            ),
          ],
          1,
          1,
          null
        )
      )
    ).rejects.toThrow(/outside the requested approved scope/);

    await expect(
      readGhlSurveyCompletions(base, async () =>
        page(
          [rawSubmission("wrong-time", "2026-10-30T00:00:00.000Z")],
          1,
          1,
          null
        )
      )
    ).rejects.toThrow(/outside the requested date window/);

    await expect(
      readGhlSurveyCompletions(base, async request =>
        request.page === 1
          ? page(
              Array.from({ length: 100 }, (_, index) =>
                rawSubmission(`page-${index}`, "2026-10-10T12:00:00.000Z")
              ),
              101,
              1,
              null
            )
          : page(
              [rawSubmission("two", "2026-10-11T12:00:00.000Z")],
              101,
              2,
              null
            )
      )
    ).rejects.toThrow(/next-page metadata/);
  });

  it("does not derive cadence from a submitted survey ID", async () => {
    const result = await readGhlSurveyCompletions(
      {
        startAt: "2026-10-01",
        endAt: "2026-10-29",
        surveyIds: [WEEKLY_SURVEY],
      },
      async () =>
        page(
          [rawSubmission("submission", "2026-10-20T12:00:00.000Z")],
          1,
          1,
          null
        )
    );

    expect(result.submissions[0]).not.toHaveProperty("cadence");
  });
});
