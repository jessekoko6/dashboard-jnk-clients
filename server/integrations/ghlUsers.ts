import { z } from "zod";

/**
 * The documented Search Users endpoint requires the `users.readonly` scope.
 * These are business-routing identifiers, not credentials.
 */
export const GHL_USERS_SEARCH_URL =
  "https://services.leadconnectorhq.com/users/search";
export const GHL_USERS_API_VERSION = "2023-02-21";
export const GHL_USERS_COMPANY_ID = "yUgwrEIRniDhXvTrMPFe";
export const GHL_USERS_LOCATION_ID = "sTATGdVMRKSG0iclq2nb";
export const GHL_USERS_PAGE_LIMIT = 100;
export const GHL_USERS_MAX_PAGES = 20;

const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The minimized directory record deliberately excludes roles, emails, phone
 * numbers, and every other staff attribute returned by GHL.
 */
export type GhlDirectoryOwner = {
  id: string;
  name: string | null;
  deleted: boolean;
};

export type GhlOwnerDirectory = ReadonlyMap<string, GhlDirectoryOwner>;

export type GhlUsersSearchRequest = {
  companyId: typeof GHL_USERS_COMPANY_ID;
  locationId: typeof GHL_USERS_LOCATION_ID;
  limit: typeof GHL_USERS_PAGE_LIMIT;
  skip: number;
};

export type GhlUsersSearchPage = (
  request: GhlUsersSearchRequest
) => Promise<unknown>;

export class GhlUsersReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GhlUsersReadError";
  }
}

const rawOwnerSchema = z
  .object({
    id: z.string().trim().min(1).max(191),
    name: z.string().trim().max(320).nullable().optional(),
    deleted: z.boolean().optional().default(false),
  })
  // Strip roles and all other staff information at the adapter boundary.
  .strip();

const rawPageSchema = z
  .object({
    users: z.array(rawOwnerSchema).max(GHL_USERS_PAGE_LIMIT),
    count: z
      .number()
      .int()
      .min(0)
      .max(GHL_USERS_PAGE_LIMIT * GHL_USERS_MAX_PAGES),
  })
  .strip();

type RawUsersPage = z.infer<typeof rawPageSchema>;

function normalizeOwner(owner: z.infer<typeof rawOwnerSchema>): GhlDirectoryOwner {
  return {
    id: owner.id,
    name: owner.name || null,
    deleted: owner.deleted,
  };
}

async function readPage(
  reader: GhlUsersSearchPage,
  request: GhlUsersSearchRequest
): Promise<RawUsersPage> {
  try {
    return rawPageSchema.parse(await reader(request));
  } catch (error) {
    if (error instanceof GhlUsersReadError) throw error;
    // Never include an upstream response body or staff values in a surfaced error.
    throw new GhlUsersReadError(
      "GHL user directory returned an unexpected response shape."
    );
  }
}

/**
 * Reads every page declared by GHL's `count` field or fails before returning a
 * partial directory. The complete result is indexed only by stable GHL user ID.
 */
export async function collectCompleteGhlUsers(
  reader: GhlUsersSearchPage
): Promise<Map<string, GhlDirectoryOwner>> {
  const requestFor = (skip: number): GhlUsersSearchRequest => ({
    companyId: GHL_USERS_COMPANY_ID,
    locationId: GHL_USERS_LOCATION_ID,
    limit: GHL_USERS_PAGE_LIMIT,
    skip,
  });

  const first = await readPage(reader, requestFor(0));
  const expectedTotal = first.count;
  const pages = Math.ceil(expectedTotal / GHL_USERS_PAGE_LIMIT);
  if (pages > GHL_USERS_MAX_PAGES) {
    throw new GhlUsersReadError(
      "GHL user directory exceeds the configured bounded pagination limit."
    );
  }

  const owners = new Map<string, GhlDirectoryOwner>();
  const addPage = (page: RawUsersPage, request: GhlUsersSearchRequest) => {
    if (page.count !== expectedTotal) {
      throw new GhlUsersReadError(
        "GHL user directory count changed during the bounded read."
      );
    }
    const expectedItems = Math.min(
      GHL_USERS_PAGE_LIMIT,
      Math.max(0, expectedTotal - request.skip)
    );
    if (page.users.length !== expectedItems) {
      throw new GhlUsersReadError(
        "GHL user directory did not provide complete declared page coverage."
      );
    }
    for (const rawOwner of page.users) {
      const owner = normalizeOwner(rawOwner);
      if (owners.has(owner.id)) {
        throw new GhlUsersReadError(
          "GHL user directory returned duplicate user coverage."
        );
      }
      owners.set(owner.id, owner);
    }
  };

  addPage(first, requestFor(0));
  for (let page = 1; page < pages; page += 1) {
    const request = requestFor(page * GHL_USERS_PAGE_LIMIT);
    addPage(await readPage(reader, request), request);
  }

  if (owners.size !== expectedTotal) {
    throw new GhlUsersReadError(
      "GHL user directory did not establish complete unique coverage."
    );
  }
  return owners;
}

function protectedGhlApiToken(): string | null {
  // This runtime secret is intentionally read only inside a server-side adapter.
  const token = process.env.GHL_API_TOKEN?.trim();
  return token || null;
}

/** Returns credential availability only, never the protected credential. */
export function isGhlUsersReadConfigured(): boolean {
  return Boolean(protectedGhlApiToken());
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function retryableStatusFromMessage(message: string): boolean {
  const status = /^GHL user directory failed with HTTP (\d{3})\.$/.exec(message)?.[1];
  return status ? retryableStatus(Number(status)) : false;
}

async function protectedUsersSearchPage(
  request: GhlUsersSearchRequest
): Promise<unknown> {
  const token = protectedGhlApiToken();
  if (!token) {
    throw new GhlUsersReadError(
      "GHL protected runtime credential is not configured."
    );
  }

  let lastFailure: GhlUsersReadError | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const query = new URLSearchParams({
        companyId: request.companyId,
        locationId: request.locationId,
        limit: String(request.limit),
        skip: String(request.skip),
      });
      const response = await fetch(`${GHL_USERS_SEARCH_URL}?${query}`, {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          Version: GHL_USERS_API_VERSION,
          accept: "application/json",
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        const failure = new GhlUsersReadError(
          `GHL user directory failed with HTTP ${response.status}.`
        );
        if (!retryableStatus(response.status) || attempt === MAX_ATTEMPTS) {
          throw failure;
        }
        lastFailure = failure;
      } else {
        try {
          return await response.json();
        } catch {
          throw new GhlUsersReadError(
            "GHL user directory returned invalid JSON."
          );
        }
      }
    } catch (error) {
      if (
        error instanceof GhlUsersReadError &&
        !retryableStatusFromMessage(error.message)
      ) {
        throw error;
      }
      lastFailure =
        error instanceof GhlUsersReadError
          ? error
          : new GhlUsersReadError(
              "GHL user directory request timed out or was unavailable."
            );
      if (attempt === MAX_ATTEMPTS) throw lastFailure;
    } finally {
      clearTimeout(timeout);
    }
    await new Promise(resolve => setTimeout(resolve, 150 * attempt));
  }
  throw lastFailure ?? new GhlUsersReadError("GHL user directory was unavailable.");
}

/**
 * Retrieves a complete, minimized user directory for the approved company and
 * location. This adapter is read-only and never grants membership or access.
 */
export async function readGhlUsersDirectory(
  reader: GhlUsersSearchPage = protectedUsersSearchPage
): Promise<GhlOwnerDirectory> {
  return collectCompleteGhlUsers(reader);
}
