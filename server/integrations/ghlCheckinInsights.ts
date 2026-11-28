import { z } from "zod";
import {
  APPROVED_GHL_SURVEY_IDS,
  GHL_SURVEY_API_VERSION,
  GHL_SURVEY_LOCATION_ID,
  GHL_SURVEY_PAGE_LIMIT,
  GHL_SURVEY_SUBMISSIONS_URL,
  type ApprovedGhlSurveyId,
  type GhlSurveyDateWindow,
} from "./ghlSurveys";

// The approved six-month initial window presently requires 34 pages for the
// busiest form. This remains bounded per form and is separate from the leaner
// completion-monitor page cap.
const MAX_PAGES = 50;
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 15_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ABSOLUTE_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * These are the only survey fields that may be sent to the transient classifier.
 * They were verified as long-form prompts; no choice, numeric, identity, device,
 * session, goal, or system field is accepted here.
 */
export const CHECKIN_INSIGHT_PROMPTS = {
  j0kNXmQCObGQNS6lHEKZ: "Training struggle",
  aOTMqHKYx4Cu7vaPzLfp: "Nutrition struggle",
  S7uZsRAnWav6LYylc5s8: "Upcoming challenge",
  wpNLkJQvS7MP8eGLmNU2: "Program or support gap",
  oI4K3UF8HFAdNdskhlfc: "Training win",
  s6jnmtX8W1DhIqItbw9L: "Nutrition win",
  aUwJ3WcdfOgvTImNbDzI: "Non-scale victory",
} as const;

export type CheckinInsightPromptKey = keyof typeof CHECKIN_INSIGHT_PROMPTS;
const approvedPromptKeys = new Set<string>(Object.keys(CHECKIN_INSIGHT_PROMPTS));
const approvedSurveyIds = new Set<string>(APPROVED_GHL_SURVEY_IDS);

export type TransientCheckinAnswer = {
  promptKey: CheckinInsightPromptKey;
  text: string;
};

/**
 * This type carries only allowlisted in-process answer text. The server may
 * durably store these exact approved values in its strict Head Coach-only
 * response table; they are not otherwise returned to the browser.
 */
export type GhlCheckinInsightSubmission = {
  id: string;
  contactId: string;
  surveyId: ApprovedGhlSurveyId;
  createdAt: string;
  answers: TransientCheckinAnswer[];
};

export type GhlCheckinInsightPageRequest = GhlSurveyDateWindow & {
  locationId: typeof GHL_SURVEY_LOCATION_ID;
  surveyId: ApprovedGhlSurveyId;
  limit: typeof GHL_SURVEY_PAGE_LIMIT;
  page: number;
};

export type GhlCheckinInsightPageReader = (
  request: GhlCheckinInsightPageRequest
) => Promise<unknown>;

export type GhlCheckinInsightRead = {
  requestedWindow: GhlSurveyDateWindow;
  submissions: GhlCheckinInsightSubmission[];
  coverageComplete: true;
};

export class GhlCheckinInsightReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhlCheckinInsightReadError";
  }
}

const metadataSchema = z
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
  .strip();

const metadataPageSchema = z
  .object({
    submissions: z.array(z.unknown()).max(GHL_SURVEY_PAGE_LIMIT),
    meta: z
      .object({
        total: z.number().int().min(0).max(GHL_SURVEY_PAGE_LIMIT * MAX_PAGES),
        currentPage: z.number().int().min(1).max(MAX_PAGES),
        nextPage: z.number().int().min(1).max(MAX_PAGES).nullable().optional(),
      })
      .strip(),
  })
  .strip();

type MetadataPage = z.infer<typeof metadataPageSchema>;

type ObjectRecord = Record<string, unknown>;

function objectRecord(value: unknown): ObjectRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as ObjectRecord)
    : null;
}

function stringField(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

const NON_TEXT_INPUT_TYPE =
  /(?:radio|dropdown|select|checkbox|multi[\s_-]*select|numeric|number|button|slider|scale|rating)/i;
const NON_WRITTEN_SCALAR = /^(?:\d+(?:\.\d+)?|yes|no|true|false|n\/?a|none|select(?:ed)?|option\s*\d+)$/i;

/**
 * A response keyed to an approved long-form field is still rejected when the
 * upstream entry declares a choice, numeric, or button input. This keeps the
 * allowlist from becoming a bypass if a form is later edited upstream.
 */
function isDeclaredFreeTextEntry(value: unknown): boolean {
  const entry = objectRecord(value);
  if (!entry) return typeof value === "string";
  const descriptors = [
    entry.fieldType,
    entry.questionType,
    entry.inputType,
    entry.answerType,
    entry.type,
  ];
  return !descriptors.some(
    descriptor => typeof descriptor === "string" && NON_TEXT_INPUT_TYPE.test(descriptor)
  );
}

function canonicalDate(value: string): boolean {
  if (!DATE_ONLY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validateWindow(window: GhlSurveyDateWindow): void {
  if (!canonicalDate(window.startAt) || !canonicalDate(window.endAt)) {
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight reads require valid YYYY-MM-DD dates."
    );
  }
  if (window.startAt > window.endAt) {
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight read start date must not be after its end date."
    );
  }
}

function entryText(value: unknown): string | null {
  if (!isDeclaredFreeTextEntry(value)) return null;
  if (typeof value === "string") return writtenText(value);
  const entry = objectRecord(value);
  if (!entry) return null;
  // Only scalar string values are accepted. Arrays, number scores, button IDs,
  // checkbox values, and nested application metadata are rejected.
  return writtenText(
    stringField(entry.value) ??
      stringField(entry.answer) ??
      stringField(entry.text) ??
      stringField(entry.response)
  );
}

/** The `others` API representation has no input-type metadata. Reject values
 * that are plainly numeric or common choice encodings, even at an approved
 * field ID, rather than treating them as client-written feedback. */
function writtenText(value: string | null): string | null {
  const text = value?.trim() ?? "";
  if (!text || NON_WRITTEN_SCALAR.test(text) || !/\p{L}/u.test(text)) {
    return null;
  }
  return text;
}

function answerKey(value: ObjectRecord): string | null {
  return (
    stringField(value.questionId) ??
    stringField(value.fieldId) ??
    stringField(value.id) ??
    stringField(value.key)
  );
}

/**
 * Filters raw submission data before it crosses the adapter boundary. The
 * permissive container support accommodates the documented API's evolving
 * answer representation, while every accepted value still requires an exact
 * allowlisted prompt key and a scalar nonblank string.
 */
export function extractAllowedFreeTextAnswers(submission: unknown): TransientCheckinAnswer[] {
  const raw = objectRecord(submission);
  if (!raw) return [];
  const containers = [
    raw.answers,
    raw.responses,
    raw.surveyResponse,
    raw.surveyResponses,
    raw.fields,
    // The verified current GHL survey-submissions response stores submitted
    // custom values beneath `others`. The exact prompt-key allowlist below
    // still discards every identity, system, choice, number, and unknown field.
    raw.others,
  ];
  const byPrompt = new Map<CheckinInsightPromptKey, string>();

  for (const container of containers) {
    if (Array.isArray(container)) {
      for (const item of container) {
        const entry = objectRecord(item);
        if (!entry) continue;
        const key = answerKey(entry);
        if (!key || !approvedPromptKeys.has(key) || byPrompt.has(key as CheckinInsightPromptKey)) {
          continue;
        }
        const text = entryText(item);
        if (text) byPrompt.set(key as CheckinInsightPromptKey, text);
      }
      continue;
    }

    const record = objectRecord(container);
    if (!record) continue;
    for (const [key, value] of Object.entries(record)) {
      if (!approvedPromptKeys.has(key) || byPrompt.has(key as CheckinInsightPromptKey)) {
        continue;
      }
      const text = entryText(value);
      if (text) byPrompt.set(key as CheckinInsightPromptKey, text);
    }
  }

  return Array.from(byPrompt, ([promptKey, text]) => ({ promptKey, text }));
}

function normalizeSubmission(
  raw: unknown,
  request: GhlCheckinInsightPageRequest
): GhlCheckinInsightSubmission {
  const metadata = metadataSchema.parse(raw);
  if (metadata.surveyId !== request.surveyId || !approvedSurveyIds.has(metadata.surveyId)) {
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight submissions included a form outside approved scope."
    );
  }
  const date = new Date(metadata.createdAt).toISOString().slice(0, 10);
  if (date < request.startAt || date > request.endAt) {
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight submissions included a timestamp outside the requested window."
    );
  }
  return {
    id: metadata.id,
    contactId: metadata.contactId,
    surveyId: metadata.surveyId as ApprovedGhlSurveyId,
    createdAt: metadata.createdAt,
    answers: extractAllowedFreeTextAnswers(raw),
  };
}

async function parsePage(
  reader: GhlCheckinInsightPageReader,
  request: GhlCheckinInsightPageRequest
): Promise<MetadataPage> {
  try {
    return metadataPageSchema.parse(await reader(request));
  } catch (error) {
    if (error instanceof GhlCheckinInsightReadError) throw error;
    // Never attach an upstream body or answer text to a surfaced error.
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight submissions returned an unexpected response shape."
    );
  }
}

function assertPage(
  page: MetadataPage,
  request: GhlCheckinInsightPageRequest,
  total: number,
  pages: number
): void {
  if (page.meta.total !== total || page.meta.currentPage !== request.page) {
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight pagination metadata was inconsistent."
    );
  }
  const expectedItems =
    total === 0
      ? 0
      : Math.min(GHL_SURVEY_PAGE_LIMIT, total - (request.page - 1) * GHL_SURVEY_PAGE_LIMIT);
  if (page.submissions.length !== expectedItems) {
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight pagination coverage was incomplete."
    );
  }
  const nextPage = page.meta.nextPage;
  if (request.page < pages && nextPage !== request.page + 1) {
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight next-page metadata was inconsistent."
    );
  }
  if (request.page === pages && nextPage !== null && nextPage !== undefined) {
    throw new GhlCheckinInsightReadError(
      "GHL check-in insight final-page metadata was inconsistent."
    );
  }
}

function protectedToken(): string | null {
  const token = process.env.GHL_API_TOKEN?.trim();
  return token || null;
}

export function isGhlCheckinInsightReadConfigured(): boolean {
  return Boolean(protectedToken());
}

function retryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

async function delay(milliseconds: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function protectedInsightPage(
  request: GhlCheckinInsightPageRequest
): Promise<unknown> {
  const token = protectedToken();
  if (!token) {
    throw new GhlCheckinInsightReadError(
      "GHL protected runtime credential is not configured."
    );
  }

  let lastError: GhlCheckinInsightReadError | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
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
        lastError = new GhlCheckinInsightReadError(
          `GHL check-in insight submission read failed with HTTP ${response.status}.`
        );
        if (!retryableStatus(response.status) || attempt === MAX_ATTEMPTS) {
          throw lastError;
        }
      } else {
        try {
          return await response.json();
        } catch {
          throw new GhlCheckinInsightReadError(
            "GHL check-in insight submissions returned invalid JSON."
          );
        }
      }
    } catch (error) {
      if (error instanceof GhlCheckinInsightReadError) throw error;
      lastError = new GhlCheckinInsightReadError(
        "GHL check-in insight submission request timed out or was unavailable."
      );
      if (attempt === MAX_ATTEMPTS) throw lastError;
    } finally {
      clearTimeout(timeout);
    }
    await delay(150 * attempt);
  }
  throw lastError ?? new GhlCheckinInsightReadError("GHL check-in insight submissions were unavailable.");
}

/**
 * Reads complete, bounded coverage from only the three approved check-in forms.
 * The server sync may durably retain only these allowlisted written values for
 * strict Head Coach-only theme evidence.
 */
export async function readGhlCheckinInsightSubmissions(
  window: GhlSurveyDateWindow,
  reader: GhlCheckinInsightPageReader = protectedInsightPage
): Promise<GhlCheckinInsightRead> {
  validateWindow(window);
  const submissions = new Map<string, GhlCheckinInsightSubmission>();

  for (const surveyId of APPROVED_GHL_SURVEY_IDS) {
    const requestFor = (page: number): GhlCheckinInsightPageRequest => ({
      ...window,
      locationId: GHL_SURVEY_LOCATION_ID,
      surveyId,
      limit: GHL_SURVEY_PAGE_LIMIT,
      page,
    });
    const first = await parsePage(reader, requestFor(1));
    const pages = Math.ceil(first.meta.total / GHL_SURVEY_PAGE_LIMIT);
    if (pages > MAX_PAGES) {
      throw new GhlCheckinInsightReadError(
        "GHL check-in insight submissions exceed the configured bounded pagination limit."
      );
    }

    const add = (page: MetadataPage, request: GhlCheckinInsightPageRequest) => {
      assertPage(page, request, first.meta.total, pages);
      for (const raw of page.submissions) {
        const submission = normalizeSubmission(raw, request);
        if (submissions.has(submission.id)) {
          throw new GhlCheckinInsightReadError(
            "GHL check-in insight submissions included duplicate upstream coverage."
          );
        }
        submissions.set(submission.id, submission);
      }
    };
    add(first, requestFor(1));
    for (let page = 2; page <= pages; page += 1) {
      const request = requestFor(page);
      add(await parsePage(reader, request), request);
    }
  }

  return {
    requestedWindow: { ...window },
    submissions: Array.from(submissions.values()).sort((left, right) => {
      const byTime = left.createdAt.localeCompare(right.createdAt);
      return byTime || left.id.localeCompare(right.id);
    }),
    coverageComplete: true,
  };
}
