import { isAllowlistedMeeting } from "../retention/zoomSchedule";
import { normalizeReportEmail, type ReportRow } from "../retention/zoomMatch";

/** The Zoom app is limited to these two read scopes. */
export const ZOOM_SCOPES = [
  "meeting:read:list_past_instances:admin",
  "report:read:list_meeting_participants:admin",
] as const;

const OAUTH_URL = "https://zoom.us/oauth/token";
const API_ORIGIN = "https://api.zoom.us";

export type ZoomScopeCheck = "pass" | "fail" | "unverifiable";

export type ZoomConnectionReport = {
  pass: boolean;
  auth: "pass" | "fail";
  scopes: "pass" | "fail" | "not_checked";
  detail: string;
};

export class ZoomReadError extends Error {
  constructor(readonly code: "auth" | "transport" | "unavailable" | "incomplete" | "rejected") {
    super(code);
    this.name = "ZoomReadError";
  }
}

const MISSING = "Zoom credentials are not configured.";
const AUTH_FAILED = "Zoom authentication failed.";
const SCOPES_FAILED = "Zoom authentication succeeded, but the two approved read scopes were not confirmed.";
const PASS_DETAIL = "Zoom authentication succeeded and both approved read scopes are present. No meetings or participants were read.";

type FetchImpl = typeof fetch;

export function assessZoomScopes(scopeField: unknown): ZoomScopeCheck {
  if (typeof scopeField !== "string" || !scopeField.trim()) return "unverifiable";
  const tokens = scopeField.trim().split(/\s+/);
  const unique = new Set(tokens);
  if (unique.size !== tokens.length || unique.size !== ZOOM_SCOPES.length) return "fail";
  return ZOOM_SCOPES.every(scope => unique.has(scope)) ? "pass" : "fail";
}

export function readZoomCredentials(
  env: NodeJS.ProcessEnv = process.env
): { accountId: string; clientId: string; clientSecret: string } | null {
  const accountId = env.ZOOM_ACCOUNT_ID ?? "";
  const clientId = env.ZOOM_CLIENT_ID ?? "";
  const clientSecret = env.ZOOM_CLIENT_SECRET ?? "";
  const combined = `${accountId}${clientId}${clientSecret}`;
  if (!accountId || !clientId || !clientSecret) return null;
  if (accountId !== accountId.trim() || clientId !== clientId.trim() || clientSecret !== clientSecret.trim()) return null;
  if (clientId.includes(":") || /[\u0000-\u001f\u007f]/.test(combined)) return null;
  return { accountId, clientId, clientSecret };
}

export async function testZoomConnection(options?: {
  fetchImpl?: FetchImpl;
  env?: NodeJS.ProcessEnv;
}): Promise<ZoomConnectionReport> {
  const env = options?.env ?? process.env;
  const fetchImpl = options?.fetchImpl ?? fetch;
  if (!readZoomCredentials(env)) {
    return { pass: false, auth: "fail", scopes: "not_checked", detail: MISSING };
  }
  try {
    const token = await requestZoomToken(env, fetchImpl);
    if (token.scopes !== "pass") {
      return { pass: false, auth: "pass", scopes: "fail", detail: SCOPES_FAILED };
    }
    return { pass: true, auth: "pass", scopes: "pass", detail: PASS_DETAIL };
  } catch {
    return { pass: false, auth: "fail", scopes: "not_checked", detail: AUTH_FAILED };
  }
}

export async function requestZoomToken(
  env: NodeJS.ProcessEnv,
  fetchImpl: FetchImpl
): Promise<{ token: string; scopes: ZoomScopeCheck }> {
  const credentials = readZoomCredentials(env);
  if (!credentials) throw new ZoomReadError("auth");
  const basic = Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`, "utf8").toString("base64");
  const body = new URLSearchParams({
    grant_type: "account_credentials",
    account_id: credentials.accountId,
  });
  const payload = await zoomJson(fetchImpl, OAUTH_URL, {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization: `Basic ${basic}`,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body,
  });
  const token = typeof payload.access_token === "string" ? payload.access_token : "";
  if (!token) throw new ZoomReadError("auth");
  return { token, scopes: assessZoomScopes(payload.scope) };
}

export type HeldInstance = { meetingId: string; uuid: string; startTime: string };

export async function listPastInstances(
  fetchImpl: FetchImpl,
  token: string,
  meetingId: string
): Promise<HeldInstance[]> {
  if (!isAllowlistedMeeting(meetingId)) throw new ZoomReadError("rejected");
  const payload = await zoomJson(
    fetchImpl,
    `${API_ORIGIN}/v2/past_meetings/${meetingId}/instances`,
    { method: "GET", redirect: "manual", headers: authHeaders(token) }
  );
  const meetings = payload.meetings;
  if (meetings === undefined) return [];
  if (!Array.isArray(meetings)) throw new ZoomReadError("incomplete");
  if (meetings.length > 100) throw new ZoomReadError("incomplete");
  const instances: HeldInstance[] = [];
  for (const meeting of meetings) {
    if (!meeting || typeof meeting !== "object") throw new ZoomReadError("incomplete");
    const record = meeting as Record<string, unknown>;
    const uuid = typeof record.uuid === "string" ? record.uuid : "";
    const startTime = typeof record.start_time === "string" ? record.start_time : "";
    if (!uuid || !startTime || uuid.length > 256) throw new ZoomReadError("incomplete");
    instances.push({ meetingId, uuid, startTime });
  }
  return instances;
}

export async function listParticipantRows(
  fetchImpl: FetchImpl,
  token: string,
  uuid: string
): Promise<{ complete: boolean; rows: ReportRow[] }> {
  if (!uuid || uuid.length > 256) throw new ZoomReadError("rejected");
  const rows: ReportRow[] = [];
  let pageToken = "";
  let complete = false;
  for (let page = 0; page < 5; page += 1) {
    const url = new URL(`${API_ORIGIN}/v2/report/meetings/${encodeMeetingUuid(uuid)}/participants`);
    url.searchParams.set("page_size", "100");
    if (pageToken) url.searchParams.set("next_page_token", pageToken);
    const payload = await zoomJson(fetchImpl, url.toString(), {
      method: "GET",
      redirect: "manual",
      headers: authHeaders(token),
    });
    const participants = payload.participants;
    if (participants !== undefined && !Array.isArray(participants)) return { complete: false, rows };
    for (const participant of participants ?? []) {
      rows.push(participantRow(participant));
    }
    const next = typeof payload.next_page_token === "string" ? payload.next_page_token : "";
    if (next.length > 4096) return { complete: false, rows };
    const total = typeof payload.total_records === "number" ? payload.total_records : null;
    if (!next) {
      complete = total === null ? false : total === rows.length;
      break;
    }
    pageToken = next;
  }
  return { complete, rows };
}

function participantRow(value: unknown): ReportRow {
  if (!value || typeof value !== "object") return { email: null, admitted: false };
  const record = value as Record<string, unknown>;
  return {
    email: normalizeReportEmail(record.user_email),
    admitted: record.status === "in_meeting",
  };
}

function encodeMeetingUuid(uuid: string): string {
  const once = encodeURIComponent(uuid);
  return uuid.startsWith("/") || uuid.includes("//") ? encodeURIComponent(once) : once;
}

function authHeaders(token: string): HeadersInit {
  return { authorization: `Bearer ${token}`, accept: "application/json" };
}

async function zoomJson(fetchImpl: FetchImpl, url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const parsed = new URL(url);
  const allowed =
    url === OAUTH_URL ||
    (parsed.origin === API_ORIGIN &&
      (parsed.pathname.startsWith("/v2/past_meetings/") || parsed.pathname.startsWith("/v2/report/meetings/")));
  if (!allowed) throw new ZoomReadError("rejected");
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, redirect: "manual" });
  } catch {
    throw new ZoomReadError("transport");
  }
  if (response.status === 401 || response.status === 403) throw new ZoomReadError("auth");
  if (response.status === 404) throw new ZoomReadError("unavailable");
  if (response.status !== 200) throw new ZoomReadError("transport");
  const text = await response.text();
  if (text.length > 1_000_000) throw new ZoomReadError("incomplete");
  try {
    const payload = JSON.parse(text) as unknown;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new ZoomReadError("incomplete");
    return payload as Record<string, unknown>;
  } catch (error) {
    if (error instanceof ZoomReadError) throw error;
    throw new ZoomReadError("incomplete");
  }
}
