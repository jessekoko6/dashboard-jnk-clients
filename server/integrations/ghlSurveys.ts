import { z } from "zod";

export const GHL_SURVEY_SUBMISSIONS_URL =
  "https://services.leadconnectorhq.com/surveys/submissions";
export const GHL_SURVEY_LOCATION_ID = "sTATGdVMRKSG0iclq2nb";
export const GHL_SURVEY_API_VERSION = "2021-07-28";
export const GHL_SURVEY_PAGE_LIMIT = 100;
export const GHL_SURVEY_MAX_PAGES = 20;

/** Only these documented check-in forms may be requested by this adapter. */
export const APPROVED_GHL_SURVEY_IDS = [
  "sbZ92lskISzzgIpTNBAs",
  "6ZP86gKH2fzZ1K1ijBHM",
  "LCAGRctakc2OvaUUhXm1",
] as const;

export type ApprovedGhlSurveyId = (typeof APPROVED_GHL_SURVEY_IDS)[number];

export type GhlSurveyDateWindow = {
  /** Inclusive UTC calendar date used by the GHL API, formatted YYYY-MM-DD. */
  startAt: string;
  /** Inclusive UTC calendar date used by the GHL API, formatted YYYY-MM-DD. */
  endAt: string;
};

export type GhlSurveyPageRequest = GhlSurveyDateWindow & {
  locationId: typeof GHL_SURVEY_LOCATION_ID;
  surveyId: ApprovedGhlSurveyId;
  limit: typeof GHL_SURVEY_PAGE_LIMIT;
  page: number;
};

/**
 * The intentionally minimal submission DTO. In particular, survey answers,
 * `name`, `email`, `others`, and every other upstream field are discarded.
 */
export type GhlSurveySubmission = {
  id: string;
  contactId: string;
  surveyId: ApprovedGhlSurveyId;
  createdAt: string;
};

export type GhlSurveyPageReader = (
  request: GhlSurveyPageRequest
) => Promise<unknown>;

export type GhlSurveyCoverage = {
  surveyId: ApprovedGhlSurveyId;
  total: number;
  pages: number;
};

export type GhlSurveyRead = {
  requestedWindow: GhlSurveyDateWindow;
  surveyIds: ApprovedGhlSurveyId[];
  submissions: GhlSurveySubmission[];
  /** True only after every declared page was read and unique coverage matched metadata. */
  coverageComplete: true;
  coverage: GhlSurveyCoverage[];
};

export type GhlSurveyReadOptions = GhlSurveyDateWindow & {
  /** Defaults to all three approved form IDs. Arbitrary form IDs are rejected. */
  surveyIds?: readonly string[];
};

export class GhlSurveyReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhlSurveyReadError";
  }
}

const MAX_TOTAL_PER_SURVEY = GHL_SURVEY_PAGE_LIMIT * GHL_SURVEY_MAX_PAGES;
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 15_000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ABSOLUTE_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const approvedSurveyIdSet = new Set<string>(APPROVED_GHL_SURVEY_IDS);

const rawSubmissionSchema = z
  .object({
    id: z.string().trim().min(1).max(191),
    contactId: z.string().trim().min(1).max(191),
    surveyId: z.string().trim().min(1).max(191),
    createdAt: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine(
        value => ABSOLUTE_ISO.test(value) && Number.isFinite(Date.parse(value)),
        "createdAt must be an absolute ISO timestamp"
      ),
  })
  // Strip any PII/answer fields at parsing time. The response JSON itself is
  // transient inside the request function and is never logged or returned.
  .strip();

const rawPageSchema = z
  .object({
    submissions: z.array(rawSubmissionSchema).max(GHL_SURVEY_PAGE_LIMIT),
    meta: z
      .object({
        total: z.number().int().min(0).max(MAX_TOTAL_PER_SURVEY),
        currentPage: z.number().int().min(1).max(GHL_SURVEY_MAX_PAGES),
        nextPage: z
          .number()
          .int()
          .min(1)
          .max(GHL_SURVEY_MAX_PAGES)
          .nullable()
          .optional(),
      })
      .strip(),
  })
  .strip();

type RawPage = z.infer<typeof rawPageSchema>;

function isCanonicalDateOnly(value: string): boolean {
  const match = DATE_ONLY.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function validateWindow(window: GhlSurveyDateWindow): void {
  if (
    !isCanonicalDateOnly(window.startAt) ||
    !isCanonicalDateOnly(window.endAt)
  ) {
    throw new GhlSurveyReadError(
      "GHL survey reads require valid YYYY-MM-DD start and end dates."
    );
  }
  if (window.startAt > window.endAt) {
    throw new GhlSurveyReadError(
      "GHL survey read start date must not be after its end date."
    );
  }
}

function selectedSurveyIds(
  requested: readonly string[] | undefined
): ApprovedGhlSurveyId[] {
  const selected = requested ? [...requested] : [...APPROVED_GHL_SURVEY_IDS];
  if (!selected.length) {
    throw new GhlSurveyReadError(
      "At least one approved GHL survey ID is required for a read."
    );
  }

  const unique = new Set<string>();
  for (const surveyId of selected) {
    if (!approvedSurveyIdSet.has(surveyId)) {
      throw new GhlSurveyReadError(
        "The requested GHL survey is not an approved retention form."
      );
    }
    if (unique.has(surveyId)) {
      throw new GhlSurveyReadError(
        "The requested GHL survey list contains a duplicate form."
      );
    }
    unique.add(surveyId);
  }
  return selected as ApprovedGhlSurveyId[];
}

function utcDateOf(isoTimestamp: string): string {
  return new Date(isoTimestamp).toISOString().slice(0, 10);
}

function normalizeSubmission(
  submission: z.infer<typeof rawSubmissionSchema>,
  request: GhlSurveyPageRequest
): GhlSurveySubmission {
  if (
    submission.surveyId !== request.surveyId ||
    !approvedSurveyIdSet.has(submission.surveyId)
  ) {
    throw new GhlSurveyReadError(
      "GHL survey submissions contained a form outside the requested approved scope."
    );
  }
  const occurredOn = utcDateOf(submission.createdAt);
  if (occurredOn < request.startAt || occurredOn > request.endAt) {
    throw new GhlSurveyReadError(
      "GHL survey submissions contained a timestamp outside the requested date window."
    );
  }
  return {
    id: submission.id,
    contactId: submission.contactId,
    surveyId: submission.surveyId as ApprovedGhlSurveyId,
    createdAt: submission.createdAt,
  };
}

async function parsedPage(
  reader: GhlSurveyPageReader,
  request: GhlSurveyPageRequest
): Promise<RawPage> {
  try {
    return rawPageSchema.parse(await reader(request));
  } catch (error) {
    if (error instanceof GhlSurveyReadError) throw error;
    // Deliberately do not include an upstream body, ID, contact, answer, or PII
    // in an error that may later be surfaced in source health.
    throw new GhlSurveyReadError(
      "GHL survey submissions returned an unexpected response shape."
    );
  }
}

function assertPageMetadata(
  page: RawPage,
  request: GhlSurveyPageRequest,
  expectedTotal: number,
  expectedPages: number
): void {
  if (page.meta.total !== expectedTotal) {
    throw new GhlSurveyReadError(
      "GHL survey submission total changed during the bounded read."
    );
  }
  if (page.meta.currentPage !== request.page) {
    throw new GhlSurveyReadError(
      "GHL survey submission pagination metadata did not match the requested page."
    );
  }
  const expectedItems =
    expectedTotal === 0
      ? 0
      : Math.min(
          GHL_SURVEY_PAGE_LIMIT,
          expectedTotal - (request.page - 1) * GHL_SURVEY_PAGE_LIMIT
        );
  if (page.submissions.length !== expectedItems) {
    throw new GhlSurveyReadError(
      "GHL survey submission page did not provide complete declared coverage."
    );
  }

  const nextPage = page.meta.nextPage;
  if (request.page < expectedPages) {
    if (nextPage !== request.page + 1) {
      throw new GhlSurveyReadError(
        "GHL survey submission next-page metadata was incomplete or inconsistent."
      );
    }
  } else if (nextPage !== null && nextPage !== undefined) {
    throw new GhlSurveyReadError(
      "GHL survey submission final-page metadata was inconsistent."
    );
  }
}

/**
 * Collects exactly one approved form's declared result set. It throws before
 * returning any partial data, so a caller must not advance a watermark after an
 * error. This function has no persistence, scheduling, or cadence inference.
 */
export async function collectCompleteSurveySubmissions(
  reader: GhlSurveyPageReader,
  firstRequest: Omit<GhlSurveyPageRequest, "page" | "limit">
): Promise<{
  submissions: GhlSurveySubmission[];
  coverage: GhlSurveyCoverage;
}> {
  validateWindow(firstRequest);
  if (firstRequest.locationId !== GHL_SURVEY_LOCATION_ID) {
    throw new GhlSurveyReadError(
      "GHL survey reads are restricted to the approved retention location."
    );
  }
  if (!approvedSurveyIdSet.has(firstRequest.surveyId)) {
    throw new GhlSurveyReadError(
      "The requested GHL survey is not an approved retention form."
    );
  }

  const requestFor = (page: number): GhlSurveyPageRequest => ({
    ...firstRequest,
    limit: GHL_SURVEY_PAGE_LIMIT,
    page,
  });
  const first = await parsedPage(reader, requestFor(1));
  const expectedTotal = first.meta.total;
  const expectedPages = Math.ceil(expectedTotal / GHL_SURVEY_PAGE_LIMIT);
  if (expectedPages > GHL_SURVEY_MAX_PAGES) {
    throw new GhlSurveyReadError(
      "GHL survey submissions exceed the configured bounded pagination limit."
    );
  }

  const submissions = new Map<string, GhlSurveySubmission>();
  const addPage = (page: RawPage, request: GhlSurveyPageRequest) => {
    assertPageMetadata(page, request, expectedTotal, expectedPages);
    for (const raw of page.submissions) {
      const submission = normalizeSubmission(raw, request);
      if (submissions.has(submission.id)) {
        throw new GhlSurveyReadError(
          "GHL survey submissions returned duplicate submission coverage."
        );
      }
      submissions.set(submission.id, submission);
    }
  };

  addPage(first, requestFor(1));
  for (let page = 2; page <= expectedPages; page += 1) {
    const request = requestFor(page);
    addPage(await parsedPage(reader, request), request);
  }

  if (submissions.size !== expectedTotal) {
    throw new GhlSurveyReadError(
      "GHL survey submissions did not establish complete unique coverage."
    );
  }
  return {
    submissions: [...submissions.values()],
    coverage: {
      surveyId: firstRequest.surveyId,
      total: expectedTotal,
      pages: expectedPages,
    },
  };
}

function protectedToken(): string | null {
  // Read only within the server adapter; never expose or log the credential.
  const token = process.env.GHL_API_TOKEN?.trim();
  return token || null;
}

/** Returns credential availability only, never the token. */
export function isGhlSurveyReadConfigured(): boolean {
  return Boolean(protectedToken());
}

function shouldRetryStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/** A single, bounded HTTP page read with timeout and retry only for availability failures. */
async function protectedSurveyPage(
  request: GhlSurveyPageRequest
): Promise<unknown> {
  const token = protectedToken();
  if (!token) {
    throw new GhlSurveyReadError(
      "GHL protected runtime credential is not configured."
    );
  }

  let lastFailure: GhlSurveyReadError | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let retry = false;
    try {
      const query = new URLSearchParams({
        locationId: request.locationId,
        surveyId: request.surveyId,
        limit: String(request.limit),
        page: String(request.page),
        startAt: request.startAt,
        endAt: request.endAt,
      });
      const response = await fetch(`${GHL_SURVEY_SUBMISSIONS_URL}?${query}`, {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          Version: GHL_SURVEY_API_VERSION,
          accept: "application/json",
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        const failure = new GhlSurveyReadError(
          `GHL survey submissions failed with HTTP ${response.status}.`
        );
        if (!shouldRetryStatus(response.status) || attempt === MAX_ATTEMPTS) {
          throw failure;
        }
        lastFailure = failure;
        retry = true;
      } else {
        try {
          return await response.json();
        } catch {
          throw new GhlSurveyReadError(
            "GHL survey submissions returned invalid JSON."
          );
        }
      }
    } catch (error) {
      if (error instanceof GhlSurveyReadError) throw error;
      lastFailure = new GhlSurveyReadError(
        "GHL survey submission request timed out or was unavailable."
      );
      if (attempt === MAX_ATTEMPTS) throw lastFailure;
      retry = true;
    } finally {
      clearTimeout(timeout);
    }
    if (retry) await delay(150 * attempt);
  }
  throw (
    lastFailure ??
    new GhlSurveyReadError("GHL survey submissions were unavailable.")
  );
}

/**
 * Reads actual, allowlisted GHL survey submissions for an inclusive date-only
 * API window. The coordinator remains responsible for its precise local-time
 * filtering and for advancing a watermark only after `coverageComplete`.
 */
export async function readGhlSurveyCompletions(
  options: GhlSurveyReadOptions,
  reader: GhlSurveyPageReader = protectedSurveyPage
): Promise<GhlSurveyRead> {
  const requestedWindow = { startAt: options.startAt, endAt: options.endAt };
  validateWindow(requestedWindow);
  const surveyIds = selectedSurveyIds(options.surveyIds);
  const coverage: GhlSurveyCoverage[] = [];
  const bySubmissionId = new Map<string, GhlSurveySubmission>();

  for (const surveyId of surveyIds) {
    const result = await collectCompleteSurveySubmissions(reader, {
      locationId: GHL_SURVEY_LOCATION_ID,
      surveyId,
      ...requestedWindow,
    });
    coverage.push(result.coverage);
    for (const submission of result.submissions) {
      if (bySubmissionId.has(submission.id)) {
        throw new GhlSurveyReadError(
          "GHL survey submissions returned duplicate coverage across approved forms."
        );
      }
      bySubmissionId.set(submission.id, submission);
    }
  }

  return {
    requestedWindow,
    surveyIds,
    submissions: [...bySubmissionId.values()].sort((left, right) => {
      const byTime = left.createdAt.localeCompare(right.createdAt);
      return byTime || left.id.localeCompare(right.id);
    }),
    coverageComplete: true,
    coverage,
  };
}
