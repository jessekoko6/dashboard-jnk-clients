import type { PulseDetail, PulsePage } from "@shared/pulse";
import type {
  AccessInfo,
  AppRole,
  CaseDetail,
  CaseStatus,
  CheckinInsightsData,
  DashboardData,
  DataMode,
} from "@shared/retention";
import type {
  TrainerizeMessageInbox,
  TrainerizeMessageSetup,
} from "@shared/trainerizeMessages";

type JsonRecord = Record<string, unknown>;

export type DashboardInput = {
  mode: DataMode;
  view?: "head" | "coach";
  coachId?: string;
};

export type PulseInput = DashboardInput;

export type ZoomConnectionReport = {
  pass: boolean;
  auth: "pass" | "fail";
  scopes: "pass" | "fail" | "not_checked";
  detail: string;
};

export type TrainerizeProbeSlice = {
  result: "ok" | "failed" | "not available";
  httpStatus: number | null;
  fieldNames: string[];
  recordCount: number | null;
  dayCount: number | null;
  dateRange: { start: string; end: string } | null;
};

export type TrainerizeDataProbe = {
  workouts: TrainerizeProbeSlice;
  nutrition: TrainerizeProbeSlice;
  habits: TrainerizeProbeSlice;
  programPhase: TrainerizeProbeSlice;
};

export type InsightsInput = {
  mode: DataMode;
  windowDays?: 30 | 90 | 180;
};

export type UpdateCaseInput = {
  id: string;
  status: CaseStatus;
  followUpDue?: string | null;
  barrier?: string;
  confirmedIntent?: string | null;
  requestedSpace?: boolean;
};

export type AddInterventionInput = {
  caseId: string;
  kind: string;
  note: string;
  outcome?: string;
};

export type TeamMemberInput = {
  email: string;
  name: string;
  role: "head_coach" | "coach";
  coachId?: string;
};

export type DraftResult = {
  draft: string;
  action: string;
  source: "rules" | "template" | "AI" | string;
};

export type TeamMember = {
  id: string;
  name: string;
  email: string;
  role: AppRole;
  coachId: string | null;
};
export type SourceOwner = {
  coachId: string;
  label: string;
};
export type GhlRosterSyncResult = {
  status: "healthy" | "awaiting_setup" | "error";
  contactsRead: number;
  clientsImported: number;
  setupIssues: number;
  cadenceGroups: { weekly: number; biweekly: number; monthly: number };
  currentOldTagConflicts: number;
  anchorAmbiguities: number;
  message: string;
};

export class RetentionApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "RetentionApiError";
    this.status = status;
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;

  const raw = payload.error;
  if (typeof raw.message === "string") return raw.message;
  if (isRecord(raw.json) && typeof raw.json.message === "string")
    return raw.json.message;
  return null;
}

function unwrapResponse<T>(payload: unknown, status: number): T {
  const reportedError = errorMessage(payload);
  if (reportedError) throw new RetentionApiError(reportedError, status);

  if (
    !isRecord(payload) ||
    !isRecord(payload.result) ||
    !isRecord(payload.result.data)
  ) {
    throw new RetentionApiError(
      "The server returned an unexpected response.",
      status
    );
  }

  if (!("json" in payload.result.data)) {
    throw new RetentionApiError(
      "The server response did not contain data.",
      status
    );
  }

  return payload.result.data.json as T;
}

function previewAuthHeaders(): Record<string, string> {
  return {};
}

async function callProcedure<T>(
  procedure: string,
  input: JsonRecord,
  method: "GET" | "POST"
): Promise<T> {
  const envelope = { json: input };
  const url =
    method === "GET"
      ? `/api/trpc/${procedure}?input=${encodeURIComponent(JSON.stringify(envelope))}`
      : `/api/trpc/${procedure}`;

  const headers: Record<string, string> = previewAuthHeaders();
  if (method === "POST") headers["Content-Type"] = "application/json";

  const response = await fetch(url, {
    method,
    credentials: "include",
    headers,
    cache: "no-store",
    body: method === "POST" ? JSON.stringify(envelope) : undefined,
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new RetentionApiError(
      "The retention service did not return JSON.",
      response.status
    );
  }

  if (!response.ok) {
    throw new RetentionApiError(
      errorMessage(payload) ??
        `The retention service returned ${response.status}.`,
      response.status
    );
  }

  return unwrapResponse<T>(payload, response.status);
}

/** Keep credential input out of URLs/caches and never expose provider error details. */
async function importTrainerizeMessageKey(input: {
  token: string;
}): Promise<{ keyId: string }> {
  const message =
    "The Trainerize verification key import could not be confirmed.";
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(input.token)) {
    throw new RetentionApiError(message, 400);
  }
  let status = 0;
  try {
    const response = await fetch(
      "/api/trpc/retention.importTrainerizeMessageKey",
      {
        method: "POST",
        credentials: "include",
        headers: {
          ...previewAuthHeaders(),
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ json: { token: input.token } }),
      }
    );
    status = response.status;
    const payload: unknown = await response.json();
    if (
      !response.ok ||
      !isRecord(payload) ||
      "error" in payload ||
      !isRecord(payload.result) ||
      !isRecord(payload.result.data) ||
      !isRecord(payload.result.data.json) ||
      typeof payload.result.data.json.keyId !== "string" ||
      !payload.result.data.json.keyId
    ) {
      throw new RetentionApiError(message, status);
    }
    // Whitelist the non-secret identifier even if a malformed response adds fields.
    return { keyId: payload.result.data.json.keyId };
  } catch {
    // Do not retain the raw error, request input, response body or a cause.
    throw new RetentionApiError(message, status);
  }
}

export const retentionApi = {
  dashboard: (input: DashboardInput) =>
    callProcedure<DashboardData>("retention.dashboard", input, "GET"),
  insights: (input: InsightsInput) =>
    callProcedure<CheckinInsightsData>("retention.insights", input, "GET"),
  detail: (input: { mode: DataMode; id: string }) =>
    callProcedure<CaseDetail>("retention.detail", input, "GET"),
  access: () => callProcedure<AccessInfo>("retention.access", {}, "GET"),
  updateCase: (input: UpdateCaseInput) =>
    callProcedure<CaseDetail>("retention.updateCase", input, "POST"),
  addIntervention: (input: AddInterventionInput) =>
    callProcedure<CaseDetail>("retention.addIntervention", input, "POST"),
  generateDraft: (input: { mode: DataMode; caseId: string }) =>
    callProcedure<DraftResult>("retention.generateDraft", input, "POST"),
  team: () => callProcedure<TeamMember[]>("retention.team", {}, "GET"),
  sourceOwners: () =>
    callProcedure<SourceOwner[]>("retention.sourceOwners", {}, "GET"),
  saveMember: (input: TeamMemberInput) =>
    callProcedure<TeamMember>("retention.saveMember", input, "POST"),
  syncTrainerize: () =>
    callProcedure<{ message?: string; lastSuccessAt?: string | null }>(
      "retention.syncTrainerize",
      {},
      "POST"
    ),
  syncGhl: () =>
    callProcedure<GhlRosterSyncResult>("retention.syncGhl", {}, "POST"),
  syncCheckins: () =>
    callProcedure<{ status: string; message: string }>("retention.syncCheckins", {}, "POST"),
  syncZoom: () =>
    callProcedure<{ status: string; message: string }>("retention.syncZoom", {}, "POST"),
  syncCheckinInsights: (input: { windowDays?: 30 | 90 | 180 }) =>
    callProcedure<unknown>("retention.syncCheckinInsights", input, "POST"),
  trainerizeMessageSetup: () =>
    callProcedure<TrainerizeMessageSetup>(
      "retention.trainerizeMessageSetup",
      {},
      "GET"
    ),
  importTrainerizeMessageKey,
  revokeTrainerizeMessageKey: (input: { keyId: string }) =>
    callProcedure<unknown>(
      "retention.revokeTrainerizeMessageKey",
      input,
      "POST"
    ),
  trainerizeMessageInbox: (input: { cursor?: string; limit?: number }) =>
    callProcedure<TrainerizeMessageInbox>(
      "retention.trainerizeMessageInbox",
      input,
      "GET"
    ),
  pulse: (input: PulseInput) => callProcedure<PulsePage>("retention.pulse", input, "GET"),
  pulseClient: (input: PulseInput & { clientId: string }) =>
    callProcedure<PulseDetail>("retention.pulseClient", input, "GET"),
  addPulseNote: (input: { clientId: string; note: string; followUpDue?: string | null }) =>
    callProcedure<PulseDetail>("retention.addPulseNote", input, "POST"),
  testZoomConnection: () =>
    callProcedure<ZoomConnectionReport>("retention.testZoomConnection", {}, "POST"),
  testTrainerizeData: (input: { client: string }) =>
    callProcedure<TrainerizeDataProbe>("retention.testTrainerizeData", input, "POST"),
};

export const retentionKeys = {
  access: (identity: string | null) =>
    ["retention", "access", identity] as const,
  dashboard: (input: DashboardInput, identity?: string | null) =>
    input.mode === "live"
      ? (["retention", "dashboard", input, identity ?? null] as const)
      : (["retention", "dashboard", input] as const),
  insights: (input: InsightsInput, identity?: string | null) =>
    input.mode === "live"
      ? (["retention", "insights", input, identity ?? null] as const)
      : (["retention", "insights", input] as const),
  detail: (mode: DataMode, id: string, identity?: string | null) =>
    mode === "live"
      ? (["retention", "detail", mode, id, identity ?? null] as const)
      : (["retention", "detail", mode, id] as const),
  team: ["retention", "team"] as const,
  sourceOwners: ["retention", "sourceOwners"] as const,
  trainerizeMessageSetup: (identity: string | null) =>
    ["retention", "trainerizeMessageSetup", identity] as const,
  trainerizeMessageInbox: (identity: string | null, cursor?: string) =>
    ["retention", "trainerizeMessageInbox", identity, cursor] as const,
  pulse: (input: PulseInput, identity?: string | null) =>
    input.mode === "live"
      ? (["retention", "pulse", input.mode, input, identity ?? null] as const)
      : (["retention", "pulse", input.mode, input] as const),
  pulseClient: (
    mode: DataMode,
    clientId: string,
    view?: "head" | "coach",
    coachId?: string,
    identity?: string | null
  ) =>
    mode === "live"
      ? (["retention", "pulseClient", mode, clientId, view ?? null, coachId ?? null, identity ?? null] as const)
      : (["retention", "pulseClient", mode, clientId, view ?? null, coachId ?? null] as const),
};

/**
 * Retains only retention queries that are explicitly marked as demo data.
 * Queries without a mode (for example access and team settings) are live-only.
 */
export function isLiveRetentionQueryKey(queryKey: readonly unknown[]) {
  if (queryKey[0] !== "retention") return false;

  const resource = queryKey[1];
  if (resource === "detail" || resource === "pulse" || resource === "pulseClient") {
    return queryKey[2] !== "demo";
  }

  if (resource === "dashboard" || resource === "insights") {
    const input = queryKey[2];
    return !isRecord(input) || input.mode !== "demo";
  }

  return true;
}
