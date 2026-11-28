import { createHash } from "node:crypto";
import { z } from "zod";
import {
  readGhlUsersDirectory,
  type GhlOwnerDirectory,
} from "./ghlUsers";

export const GHL_LOCATION_ID = "sTATGdVMRKSG0iclq2nb";
export const GHL_CURRENT_CLIENT_TAG = "current client";
export const GHL_ROSTER_SOURCE = "ghl_roster";
export const GHL_EVENTS_SOURCE = "ghl_events";
export const HEAD_ONLY_UNASSIGNED_COACH_ID = "ghl_unassigned_head_only";

const GHL_CONTACT_SEARCH_URL =
  "https://services.leadconnectorhq.com/contacts/search";
const PAGE_LIMIT = 500;
const MAX_STANDARD_PAGES = 20;
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 15_000;

const cadenceWorkflows = [
  { id: "db7bdbb7-6c42-47b4-9854-259c01d1c176", cadence: "weekly" },
  { id: "e02d3217-1b92-474c-9ccc-8a98aa707ce4", cadence: "biweekly" },
  { id: "19e1b439-288f-4aa1-996b-c1d10aa61b96", cadence: "monthly" },
  { id: "d3e37bba-3bbc-4242-bef7-a47463699cbb", cadence: "monthly" },
] as const;

const fieldId = {
  coachAssigned: "BEIbvBJIKkNIz3ybL6p3",
  // Verified CRM DATE field: contact.deactivation_date.
  deactivationDate: "hGFPnbGS9m1jXycW5nyV",
  resignEndDate: "G0xXrDRehsQjrpacvsMU",
  clientEndDate: "SLfDxjtwXUywIKxDvy3T",
  firstWeeklyCheckin: "UhksfiiX8fiYHZe4EoIt",
  clientStartDate: "XuCIRxWDTmkeeECjJxGQ",
  firstBiweeklyCheckin: "YTFmZv4YPOdO7L7YP6W9",
  resignStartDate: "zsHvSHcvdIndmro6QT4H",
} as const;

export type GhlCadence = "weekly" | "biweekly" | "monthly" | "unknown";
export type GhlEligibility =
  | "active"
  | "paused"
  | "cancelled"
  | "completed"
  | "unknown";

export class GhlRosterReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhlRosterReadError";
  }
}

type GhlSearchFilter = {
  field: "tags" | "activeWorkflows";
  operator: "eq";
  value: string;
};

export type GhlSearchBody = {
  locationId: string;
  pageLimit: number;
  page: number;
  filters: GhlSearchFilter[];
};

type RawCustomField = { id: string; value?: unknown };
type RawContact = {
  id: string;
  locationId: string;
  assignedTo?: string | null;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  contactName?: string | null;
  tags?: string[] | null;
  customFields?: RawCustomField[] | null;
};

const rawContactSchema = z
  .object({
    id: z.string().trim().min(1).max(191),
    locationId: z.string().trim().min(1).max(191),
    assignedTo: z.string().trim().max(191).nullable().optional(),
    email: z.string().trim().max(320).nullable().optional(),
    firstName: z.string().trim().max(160).nullable().optional(),
    lastName: z.string().trim().max(160).nullable().optional(),
    contactName: z.string().trim().max(320).nullable().optional(),
    tags: z.array(z.string().trim().max(160)).max(500).nullable().optional(),
    customFields: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(191),
          value: z.unknown().optional(),
        })
      )
      .max(250)
      .nullable()
      .optional(),
  })
  .passthrough();

const searchResponseSchema = z
  .object({
    contacts: z.array(rawContactSchema).max(PAGE_LIMIT),
    total: z.number().int().min(0).max(PAGE_LIMIT * MAX_STANDARD_PAGES),
  })
  .passthrough();

export type GhlRosterContact = {
  contactId: string;
  displayName: string;
  email: string | null;
  /** Stable GHL user ID for a standard Contact Owner, when one is present. */
  sourceOwnerId: string | null;
  sourceOwnerLabel: string | null;
  sourceOwnerKind: "contact_owner" | "custom_field" | "missing";
  cadence: GhlCadence;
  activeWorkflowCadences: Exclude<GhlCadence, "unknown">[];
  eligibility: GhlEligibility;
  startDate: Date | null;
  endDate: Date | null;
  deactivationDate: Date | null;
  firstWeeklyCheckinDate: Date | null;
  firstBiweeklyCheckinDate: Date | null;
  sourceDateValues: {
    clientStart: string | null;
    /** Raw GHL DATE-field encoding; the adapter normalizes it in deactivationDate. */
    deactivation?: string | null;
    firstWeeklyCheckin: string | null;
    firstBiweeklyCheckin: string | null;
  };
  issues: string[];
};

export type GhlRosterRead = {
  contacts: GhlRosterContact[];
  workflowMatches: Record<GhlCadence, number>;
  tagConflictCount: number;
  anchorAmbiguityCount: number;
};

export type GhlSearchPage = (body: GhlSearchBody) => Promise<unknown>;

export type GhlRosterReadOptions = {
  /**
   * A complete, minimized GHL user directory keyed by stable user ID. Supplying
   * it keeps a fake contact-search test or offline caller from making an HTTP
   * directory request.
   */
  owners?: GhlOwnerDirectory;
  /** Clock injection used only for account-local deactivation-date eligibility. */
  now?: Date;
};

function cleanText(value: unknown, max = 320): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/\s+/g, " ");
  return cleaned && cleaned.length <= max ? cleaned : null;
}

function normalized(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function hasExactTag(tags: string[] | null | undefined, tag: string): boolean {
  const expected = normalized(tag);
  return Boolean(tags?.some(value => normalized(value) === expected));
}

function customFieldValue(contact: RawContact, id: string): string | null {
  const field = contact.customFields?.find(item => item.id === id);
  return cleanText(field?.value);
}

function displayName(contact: RawContact): string {
  const preferred = cleanText(contact.contactName);
  if (preferred) return preferred;
  const joined = [cleanText(contact.firstName, 160), cleanText(contact.lastName, 160)]
    .filter((part): part is string => Boolean(part))
    .join(" ");
  return joined || "Unnamed source client";
}

function parseSourceDate(value: string | null, issue: string, issues: string[]): Date | null {
  if (!value) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const parsed = dateOnly
    ? new Date(`${value}T12:00:00.000Z`)
    : new Date(value);
  if (
    Number.isNaN(parsed.getTime()) ||
    (dateOnly && parsed.toISOString().slice(0, 10) !== value)
  ) {
    issues.push(issue);
    return null;
  }
  return parsed;
}

function parseAnchorDate(
  value: string | null,
  issue: string,
  issues: string[]
): Date | null {
  if (!value) return null;
  // These two verified GHL fields have dataType DATE, not DATETIME. The API
  // serializes their calendar date at UTC midnight; this is not a local event instant.
  const calendarDate = /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z$/.test(value) ? value.slice(0, 10) : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(calendarDate)) {
    issues.push(issue);
    return null;
  }
  return parseSourceDate(calendarDate, issue, issues);
}

function accountCentralDate(now: Date): string {
  if (Number.isNaN(now.getTime())) {
    throw new GhlRosterReadError("GHL roster read requires a valid current time.");
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const byType = new Map(parts.map(part => [part.type, part.value]));
  return `${byType.get("year")!}-${byType.get("month")!}-${byType.get("day")!}`;
}

type SourceOwnerResolution = Pick<
  GhlRosterContact,
  "sourceOwnerId" | "sourceOwnerLabel" | "sourceOwnerKind"
>;

function resolveSourceOwner(
  contact: RawContact,
  owners: GhlOwnerDirectory,
  issues: string[]
): SourceOwnerResolution {
  const ownerId = cleanText(contact.assignedTo, 191);
  if (ownerId) {
    const owner = owners.get(ownerId);
    if (!owner) {
      // An assigned Owner is authoritative even if the current directory lacks
      // it; never substitute a label-only custom field in this situation.
      issues.push("unresolved_source_owner");
      return {
        sourceOwnerId: ownerId,
        sourceOwnerLabel: null,
        sourceOwnerKind: "contact_owner",
      };
    }
    if (owner.deleted) {
      // Preserve the contact's raw standard Owner ID for review, but do not
      // resolve a label that downstream code could mistake for a login grant.
      issues.push("inactive_source_owner");
      return {
        sourceOwnerId: ownerId,
        sourceOwnerLabel: null,
        sourceOwnerKind: "contact_owner",
      };
    }
    if (!owner.name) issues.push("missing_source_owner_label");
    return {
      sourceOwnerId: ownerId,
      sourceOwnerLabel: owner.name,
      sourceOwnerKind: "contact_owner",
    };
  }

  const customFieldOwner = customFieldValue(contact, fieldId.coachAssigned);
  if (customFieldOwner) {
    return {
      sourceOwnerId: null,
      sourceOwnerLabel: customFieldOwner,
      sourceOwnerKind: "custom_field",
    };
  }
  issues.push("missing_source_owner");
  return {
    sourceOwnerId: null,
    sourceOwnerLabel: null,
    sourceOwnerKind: "missing",
  };
}

/** A stable opaque source identifier. It is not an application-login grant. */
export function deriveSourceCoachId(sourceOwnerLabel: string): string {
  const key = normalized(sourceOwnerLabel);
  if (!key) throw new GhlRosterReadError("A non-empty source owner label is required.");
  return `ghl_owner_${createHash("sha256").update(key, "utf8").digest("hex").slice(0, 24)}`;
}

export function deriveCadence(workflows: Iterable<GhlCadence>): {
  cadence: GhlCadence;
  issue: string | null;
} {
  const distinct = new Set(
    Array.from(workflows).filter(
      (cadence): cadence is Exclude<GhlCadence, "unknown"> => cadence !== "unknown"
    )
  );
  if (distinct.size === 1) return { cadence: [...distinct][0]!, issue: null };
  return {
    cadence: "unknown",
    issue:
      distinct.size === 0
        ? "missing_active_cadence_workflow"
        : "conflicting_active_cadence_workflows",
  };
}

/**
 * Collects a standard-page result completely or throws before its caller can
 * apply any source updates. It intentionally never uses cursor and page in one
 * request and never accepts more than the documented 10,000-record limit.
 */
export async function collectCompleteSearch(
  search: GhlSearchPage,
  filters: GhlSearchFilter[]
): Promise<RawContact[]> {
  const first = await readPage(search, { locationId: GHL_LOCATION_ID, pageLimit: PAGE_LIMIT, page: 1, filters });
  const expectedTotal = first.total;
  const pages = Math.ceil(expectedTotal / PAGE_LIMIT);
  if (pages > MAX_STANDARD_PAGES) {
    throw new GhlRosterReadError("GHL contact search exceeds the documented standard-pagination limit.");
  }

  const contacts = new Map<string, RawContact>();
  const addPage = (items: RawContact[]) => {
    for (const contact of items) {
      if (contact.locationId !== GHL_LOCATION_ID) {
        throw new GhlRosterReadError("GHL contact search returned a contact from an unexpected location.");
      }
      if (contacts.has(contact.id)) {
        throw new GhlRosterReadError("GHL contact search returned duplicate contact coverage.");
      }
      contacts.set(contact.id, contact);
    }
  };
  addPage(first.contacts);

  for (let page = 2; page <= pages; page += 1) {
    const result = await readPage(search, { locationId: GHL_LOCATION_ID, pageLimit: PAGE_LIMIT, page, filters });
    if (result.total !== expectedTotal) {
      throw new GhlRosterReadError("GHL contact search total changed during the bounded read.");
    }
    addPage(result.contacts);
  }

  if (contacts.size !== expectedTotal) {
    throw new GhlRosterReadError("GHL contact search did not establish complete unique coverage.");
  }
  return [...contacts.values()];
}

async function readPage(
  search: GhlSearchPage,
  body: GhlSearchBody
): Promise<z.infer<typeof searchResponseSchema>> {
  try {
    return searchResponseSchema.parse(await search(body));
  } catch (error) {
    if (error instanceof GhlRosterReadError) throw error;
    // Never include an upstream response body or a contact field value in errors.
    throw new GhlRosterReadError("GHL contact search returned an unexpected response shape.");
  }
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function protectedGhlApiToken(): string | null {
  // This runtime secret is intentionally read only inside the server-side GHL adapter.
  const token = process.env.GHL_API_TOKEN?.trim();
  return token || null;
}

/** Returns only availability, never the protected credential. */
export function isGhlRosterReadConfigured(): boolean {
  return Boolean(protectedGhlApiToken());
}

async function protectedSearchPage(body: GhlSearchBody): Promise<unknown> {
  const token = protectedGhlApiToken();
  if (!token) {
    throw new GhlRosterReadError("GHL protected runtime credential is not configured.");
  }

  let lastFailure: GhlRosterReadError | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(GHL_CONTACT_SEARCH_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          version: "2023-02-21",
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        const failure = new GhlRosterReadError(
          `GHL contact search failed with HTTP ${response.status}.`
        );
        if (!retryableStatus(response.status) || attempt === MAX_ATTEMPTS) {
          throw failure;
        }
        lastFailure = failure;
      } else {
        try {
          return await response.json();
        } catch {
          throw new GhlRosterReadError("GHL contact search returned invalid JSON.");
        }
      }
    } catch (error) {
      if (error instanceof GhlRosterReadError && !retryableStatusFromMessage(error.message)) {
        throw error;
      }
      lastFailure =
        error instanceof GhlRosterReadError
          ? error
          : new GhlRosterReadError("GHL contact search request timed out or was unavailable.");
      if (attempt === MAX_ATTEMPTS) throw lastFailure;
    } finally {
      clearTimeout(timer);
    }
    await new Promise(resolve => setTimeout(resolve, 150 * attempt));
  }
  throw lastFailure ?? new GhlRosterReadError("GHL contact search was unavailable.");
}

function retryableStatusFromMessage(message: string): boolean {
  const status = /^GHL contact search failed with HTTP (\d{3})\.$/.exec(message)?.[1];
  return status ? retryableStatus(Number(status)) : false;
}

function normalizeContact(
  contact: RawContact,
  matchedCadences: Iterable<GhlCadence>,
  owners: GhlOwnerDirectory,
  todayCentral: string
): GhlRosterContact {
  const issues: string[] = [];
  const cadence = deriveCadence(matchedCadences);
  if (cadence.issue) issues.push(cadence.issue);

  const sourceOwner = resolveSourceOwner(contact, owners, issues);

  const clientStartValue = customFieldValue(contact, fieldId.clientStartDate);
  const deactivationValue = customFieldValue(contact, fieldId.deactivationDate);
  const firstWeeklyCheckinValue = customFieldValue(
    contact,
    fieldId.firstWeeklyCheckin
  );
  const firstBiweeklyCheckinValue = customFieldValue(
    contact,
    fieldId.firstBiweeklyCheckin
  );
  const startDate = parseSourceDate(
    clientStartValue,
    "invalid_start_date",
    issues
  );
  // GHL serializes its verified DATE field either as YYYY-MM-DD or UTC
  // midnight. Treat it as a calendar date rather than a local event instant.
  const deactivationDate = parseAnchorDate(
    deactivationValue,
    "invalid_deactivation_date",
    issues
  );
  const firstWeeklyCheckinDate = parseAnchorDate(
    firstWeeklyCheckinValue,
    "ambiguous_first_weekly_checkin_anchor",
    issues
  );
  const firstBiweeklyCheckinDate = parseAnchorDate(
    firstBiweeklyCheckinValue,
    "ambiguous_first_biweekly_checkin_anchor",
    issues
  );
  const clientEndDate = parseSourceDate(
    customFieldValue(contact, fieldId.clientEndDate),
    "invalid_client_end_date",
    issues
  );
  const resignEndDate = parseSourceDate(
    customFieldValue(contact, fieldId.resignEndDate),
    "invalid_resign_end_date",
    issues
  );
  const resignStartDate = parseSourceDate(
    customFieldValue(contact, fieldId.resignStartDate),
    "invalid_resign_start_date",
    issues
  );
  if (resignStartDate && !resignEndDate) issues.push("incomplete_resignation_dates");

  let endDate = clientEndDate;
  if (
    clientEndDate &&
    resignEndDate &&
    clientEndDate.getTime() !== resignEndDate.getTime()
  ) {
    // Do not silently prefer a resign date over a claimed current period end.
    // A later active period requires dated renewal context, which this approved
    // field set does not provide, so no end date is selected.
    endDate = null;
    issues.push("conflicting_end_dates_requires_renewal_review");
  } else if (!clientEndDate && resignEndDate) {
    endDate = resignEndDate;
  }

  const tagConflict = hasExactTag(contact.tags, "old client");
  if (tagConflict) issues.push("conflicting_current_and_old_client_tags");
  const invalidDeactivation = issues.includes("invalid_deactivation_date");
  const effectiveDeactivation =
    deactivationDate &&
    deactivationDate.toISOString().slice(0, 10) <= todayCentral;
  // A valid, effective CRM deactivation is the only cancellation signal in
  // this adapter. End dates and tracker/sheet state are intentionally not
  // inferred as cancellation.
  const eligibility: GhlEligibility = invalidDeactivation
    ? "unknown"
    : effectiveDeactivation
      ? "cancelled"
      : tagConflict
        ? "unknown"
        : "active";
  const activeWorkflowCadences = Array.from(
    new Set(
      Array.from(matchedCadences).filter(
        (item): item is Exclude<GhlCadence, "unknown"> => item !== "unknown"
      )
    )
  ).sort();

  return {
    contactId: contact.id,
    displayName: displayName(contact),
    email: cleanText(contact.email, 320)?.toLowerCase() ?? null,
    ...sourceOwner,
    cadence: cadence.cadence,
    activeWorkflowCadences,
    eligibility,
    startDate,
    endDate,
    deactivationDate,
    firstWeeklyCheckinDate,
    firstBiweeklyCheckinDate,
    sourceDateValues: {
      clientStart: clientStartValue,
      deactivation: deactivationValue,
      firstWeeklyCheckin: firstWeeklyCheckinValue,
      firstBiweeklyCheckin: firstBiweeklyCheckinValue,
    },
    issues,
  };
}

/**
 * Enumerates the verified exact current-client tag and each current workflow
 * group. No database write or client-history derivation happens in this layer.
 */
export async function readCurrentGhlRoster(
  search: GhlSearchPage = protectedSearchPage,
  options: GhlRosterReadOptions = {}
): Promise<GhlRosterRead> {
  const todayCentral = accountCentralDate(options.now ?? new Date());
  // Injected/fake contact searches are deliberately offline by default. The
  // protected directory is fetched only with the real protected contact reader;
  // callers can always inject a complete ID-keyed directory instead.
  const owners =
    options.owners ??
    (search === protectedSearchPage
      ? await readGhlUsersDirectory()
      : new Map<string, import("./ghlUsers").GhlDirectoryOwner>());
  const rosterFilter: GhlSearchFilter = {
    field: "tags",
    operator: "eq",
    value: GHL_CURRENT_CLIENT_TAG,
  };
  const baseContacts = await collectCompleteSearch(search, [rosterFilter]);
  const knownIds = new Set(baseContacts.map(contact => contact.id));
  const cadenceByContact = new Map<string, Set<GhlCadence>>();
  const workflowMatches: Record<GhlCadence, number> = {
    weekly: 0,
    biweekly: 0,
    monthly: 0,
    unknown: 0,
  };

  for (const workflow of cadenceWorkflows) {
    const contacts = await collectCompleteSearch(search, [
      rosterFilter,
      { field: "activeWorkflows", operator: "eq", value: workflow.id },
    ]);
    for (const contact of contacts) {
      if (!knownIds.has(contact.id)) {
        throw new GhlRosterReadError(
          "GHL workflow-group search was not contained by the exact current-client roster."
        );
      }
      const matches = cadenceByContact.get(contact.id) ?? new Set<GhlCadence>();
      matches.add(workflow.cadence);
      cadenceByContact.set(contact.id, matches);
      workflowMatches[workflow.cadence] += 1;
    }
  }

  const contacts = baseContacts.map(contact =>
    normalizeContact(
      contact,
      cadenceByContact.get(contact.id) ?? [],
      owners,
      todayCentral
    )
  );
  return {
    contacts,
    workflowMatches,
    tagConflictCount: contacts.filter(contact =>
      contact.issues.includes("conflicting_current_and_old_client_tags")
    ).length,
    anchorAmbiguityCount: contacts.filter(contact =>
      contact.issues.some(issue => issue.startsWith("ambiguous_first_"))
    ).length,
  };
}
