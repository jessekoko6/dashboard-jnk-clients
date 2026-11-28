import { env } from "./env";

export const FIELD_COACH = "contact.client__coach_assigned";
export const FIELD_START = "contact.client_start_date";
export const FIELD_END = "contact.program_end_date";

type GhlContact = {
  id: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  tags?: string[];
  dateAdded?: string;
  dateUpdated?: string;
  customFields?: Array<{ id?: string; value?: unknown }>;
};

async function ghl(path: string, init: RequestInit = {}) {
  if (!env.ghlToken) throw new Error("GHL_API_TOKEN is not set");
  const response = await fetch(`https://services.leadconnectorhq.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.ghlToken}`,
      Version: "2021-07-28",
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(`GoHighLevel ${response.status}: ${text.slice(0, 280)}`);
  }
  return data as Record<string, unknown>;
}

export async function loadFieldKeys(locationId: string): Promise<Map<string, string>> {
  const data = await ghl(`/locations/${locationId}/customFields?model=contact`);
  const fields = Array.isArray(data.customFields) ? data.customFields : [];
  const map = new Map<string, string>();
  for (const field of fields) {
    if (!field || typeof field !== "object") continue;
    const record = field as { id?: string; fieldKey?: string };
    if (record.id && record.fieldKey) map.set(record.id, record.fieldKey);
  }
  return map;
}

export async function searchContacts(locationId: string): Promise<GhlContact[]> {
  const contacts: GhlContact[] = [];
  for (let page = 1; page <= 30; page += 1) {
    const data = await ghl("/contacts/search", {
      method: "POST",
      body: JSON.stringify({ locationId, page, pageLimit: 100 }),
    });
    const batch = Array.isArray(data.contacts) ? (data.contacts as GhlContact[]) : [];
    contacts.push(...batch);
    if (batch.length < 100) break;
  }
  return contacts;
}

export function customFieldMap(contact: GhlContact, keys: Map<string, string>): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const field of contact.customFields ?? []) {
    if (!field.id) continue;
    const key = keys.get(field.id);
    if (key) mapped[key] = field.value ?? null;
  }
  return mapped;
}

export function isCoachingClient(tags: string[], fields: Record<string, unknown>): boolean {
  if (env.ghlClientTag) {
    return tags.some((tag) => tag.toLowerCase() === env.ghlClientTag!.toLowerCase());
  }
  const taggedClient = tags.some((tag) => tag.toLowerCase().includes("client"));
  return taggedClient || Boolean(fields[FIELD_START]);
}

export async function formSubmissionsSince(locationId: string, startAt: string): Promise<Array<{ contactId: string; createdAt: string }>> {
  const params = new URLSearchParams({ locationId, limit: "100", page: "1", startAt });
  const data = await ghl(`/forms/submissions?${params.toString()}`);
  const rows = Array.isArray(data.submissions) ? data.submissions : [];
  const found: Array<{ contactId: string; createdAt: string }> = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const contactId = String(record.contactId ?? record.contact_id ?? "");
    const createdAt = String(record.createdAt ?? record.created_at ?? record.submittedAt ?? "");
    if (contactId && createdAt) found.push({ contactId, createdAt });
  }
  return found;
}
