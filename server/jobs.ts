import { and, desc, eq, isNull } from "drizzle-orm";
import { headCoachEmails, normalizeEmail } from "../shared/access";
import { latestOpenedCycle, missedCheckInEvent } from "../shared/cycle";
import { assessRisk } from "../shared/risk";
import { db, withMysqlLock } from "./db";
import { env } from "./env";
import { FIELD_COACH, FIELD_END, FIELD_START, customFieldMap, formSubmissionsSince, isCoachingClient, loadFieldKeys, searchContacts } from "./ghl";
import { coachText } from "./llm";
import { activity, cases, clients, cycles, drafts, insights, memberships, messages, syncRuns, tasks, webhookEvents } from "./schema";
import { listTrainerizeUsers, recentThreads, recentWorkouts } from "./trainerize";

export const JOB_NAMES = [
  "ghl-roster",
  "check-ins",
  "retention",
  "trainerize-activity",
  "trainerize-messages",
] as const;

export type JobName = (typeof JOB_NAMES)[number];

export function isJobName(value: string): value is JobName {
  return (JOB_NAMES as readonly string[]).includes(value);
}

const INTERVALS: Record<JobName, number> = {
  "ghl-roster": 2 * 60 * 60 * 1000,
  "check-ins": 15 * 60 * 1000,
  retention: 30 * 60 * 1000,
  "trainerize-activity": 60 * 60 * 1000,
  "trainerize-messages": 5 * 60 * 1000,
};

export function jobInterval(name: JobName): number {
  return INTERVALS[name];
}

function newId(result: { insertId?: number } | Array<{ insertId?: number }>): number {
  if (Array.isArray(result)) return Number(result[0]?.insertId ?? 0);
  return Number(result.insertId ?? 0);
}

function dayString(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") {
    const date = new Date(value > 10_000_000_000 ? value : value * 1000);
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
  }
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  if (/^\d{10,13}$/.test(text)) return dayString(Number(text));
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : null;
}

function clientStatus(tags: string[], endsOn: string | null): string {
  if (tags.some((tag) => tag.toLowerCase().includes("pause"))) return "paused";
  if (endsOn && endsOn < new Date().toISOString().slice(0, 10)) return "ended";
  return "active";
}

function displayName(client: { firstName: string; lastName: string; email: string | null }) {
  const name = `${client.firstName} ${client.lastName}`.trim();
  return name || client.email || "This client";
}

async function finishRun(id: number, status: "ok" | "error", detail: string) {
  await db.update(syncRuns).set({ status, detail: detail.slice(0, 4000), finishedAt: new Date() }).where(eq(syncRuns.id, id));
}

async function noteRun(name: string, status: "skipped" | "error", detail: string) {
  await db.insert(syncRuns).values({
    jobName: name,
    status,
    detail,
    startedAt: new Date(),
    finishedAt: new Date(),
  });
}

export async function runJob(name: JobName): Promise<{ status: "ok" | "skipped" | "error"; detail: string }> {
  const locked = await withMysqlLock(`jnkcare:${name}`, async () => {
    const started = new Date();
    const inserted = await db.insert(syncRuns).values({ jobName: name, status: "running", startedAt: started });
    const runId = newId(inserted);
    try {
      const detail = await executeJob(name);
      await finishRun(runId, "ok", detail);
      return detail;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Job failed";
      await finishRun(runId, "error", detail);
      console.error(`[scheduler] ${name} failed: ${detail}`);
      return `error: ${detail}`;
    }
  });
  if (locked.skipped) {
    await noteRun(name, "skipped", "Already running");
    return { status: "skipped", detail: "Already running" };
  }
  if (locked.value.startsWith("error: ")) return { status: "error", detail: locked.value.slice(7) };
  return { status: "ok", detail: locked.value };
}

async function executeJob(name: JobName): Promise<string> {
  if (name === "ghl-roster") return syncRoster();
  if (name === "check-ins") return syncCheckIns();
  if (name === "retention") return reassessRetention();
  if (name === "trainerize-activity") return syncActivity();
  return syncMessages();
}

async function syncRoster(): Promise<string> {
  if (!env.ghlToken || !env.ghlLocationId) return "Skipped: GHL_API_TOKEN or GHL_LOCATION_ID is not set";
  const keys = await loadFieldKeys(env.ghlLocationId);
  const contacts = await searchContacts(env.ghlLocationId);
  let kept = 0;
  for (const contact of contacts) {
    const tags = (contact.tags ?? []).map(String);
    const fields = customFieldMap(contact, keys);
    if (!isCoachingClient(tags, fields)) continue;
    const endsOn = dayString(fields[FIELD_END]);
    const startedOn = dayString(fields[FIELD_START]);
    const coachName = fields[FIELD_COACH] ? String(fields[FIELD_COACH]) : null;
    const values = {
      ghlContactId: contact.id,
      firstName: contact.firstName?.trim() || "",
      lastName: contact.lastName?.trim() || "",
      email: contact.email?.trim().toLowerCase() || null,
      phone: contact.phone?.trim() || null,
      status: clientStatus(tags, endsOn),
      coachName,
      startedOn,
      endsOn,
      tags,
      customFields: fields,
      rosterSyncedAt: new Date(),
    };
    await db.insert(clients).values(values).onDuplicateKeyUpdate({
      set: {
        firstName: values.firstName,
        lastName: values.lastName,
        email: values.email,
        phone: values.phone,
        status: values.status,
        coachName: values.coachName,
        startedOn: values.startedOn,
        endsOn: values.endsOn,
        tags: values.tags,
        customFields: values.customFields,
        rosterSyncedAt: values.rosterSyncedAt,
      },
    });
    kept += 1;
  }
  return `Synced ${kept} coaching clients from ${contacts.length} contacts`;
}

async function ensureCycle(clientId: number, contactId: string | null, window: ReturnType<typeof latestOpenedCycle>, status: "open" | "missed" | "completed", source: string, eventId?: string) {
  const cycleKey = `${contactId || `client:${clientId}`}:${window.cycleDate}`;
  const existing = await db.select().from(cycles).where(eq(cycles.cycleKey, cycleKey)).limit(1);
  const row = existing[0];
  if (!row) {
    await db.insert(cycles).values({
      clientId,
      cycleDate: window.cycleDate,
      cycleKey,
      openedAt: new Date(window.openedAt),
      dueAt: new Date(window.dueAt),
      status,
      source,
      eventId: eventId ?? null,
      completedAt: status === "completed" ? new Date() : null,
      missedAt: status === "missed" ? new Date() : null,
    });
    return status;
  }
  if (row.status === "completed") return "completed";
  if (status === "open") return row.status;
  if (row.status === status) return status;
  await db.update(cycles).set({
    status,
    source,
    eventId: eventId ?? row.eventId,
    missedAt: status === "missed" ? new Date() : row.missedAt,
    completedAt: status === "completed" ? new Date() : row.completedAt,
  }).where(eq(cycles.id, row.id));
  return status;
}

async function syncCheckIns(): Promise<string> {
  const roster = await db.select().from(clients).where(eq(clients.status, "active"));
  const window = latestOpenedCycle(new Date(), env.accountTimeZone);
  let submissions: Array<{ contactId: string; createdAt: string }> | null = null;
  if (env.ghlToken && env.ghlLocationId) {
    try {
      submissions = await formSubmissionsSince(env.ghlLocationId, window.openedAt);
    } catch (error) {
      console.error(`[check-ins] form poll failed: ${error instanceof Error ? error.message : error}`);
      submissions = null;
    }
  }
  const submitted = new Set(
    (submissions ?? [])
      .filter((row) => {
        const at = new Date(row.createdAt).getTime();
        return at >= new Date(window.openedAt).getTime() && at <= new Date(window.dueAt).getTime();
      })
      .map((row) => row.contactId),
  );
  let opened = 0;
  let missed = 0;
  let completed = 0;
  for (const client of roster) {
    const didSubmit = client.ghlContactId ? submitted.has(client.ghlContactId) : false;
    if (didSubmit) {
      const status = await ensureCycle(client.id, client.ghlContactId, window, "completed", "ghl-form");
      if (status === "completed") {
        completed += 1;
        await db.update(clients).set({ lastCheckInAt: new Date() }).where(eq(clients.id, client.id));
      }
      continue;
    }
    if (window.phase === "open") {
      await ensureCycle(client.id, client.ghlContactId, window, "open", "monitor");
      opened += 1;
      continue;
    }
    if (submissions === null) continue;
    const status = await ensureCycle(client.id, client.ghlContactId, window, "missed", "monitor");
    if (status === "missed") missed += 1;
  }
  return `Cycles open ${opened}, completed ${completed}, missed ${missed}`;
}

export async function acceptMissedCheckIn(input: {
  contactId: string;
  occurredAt?: string;
  eventId?: string;
  cycleId?: string;
  openedAt?: string;
  dueAt?: string;
}) {
  const occurredAt = input.occurredAt || new Date().toISOString();
  const derived = missedCheckInEvent(input.contactId, occurredAt, env.accountTimeZone);
  const eventId = input.eventId || derived?.eventId;
  if (!eventId || !derived) return { accepted: false, reason: "before-verified-deadline" };
  const duplicate = await db.select().from(webhookEvents).where(and(eq(webhookEvents.source, "ghl-missed"), eq(webhookEvents.eventId, eventId))).limit(1);
  if (duplicate[0]) return { accepted: true, duplicate: true, eventId };
  const found = await db.select().from(clients).where(eq(clients.ghlContactId, input.contactId)).limit(1);
  let client = found[0];
  if (!client) {
    const inserted = await db.insert(clients).values({
      ghlContactId: input.contactId,
      firstName: "New",
      lastName: "check-in",
      status: "active",
    });
    const id = newId(inserted);
    client = (await db.select().from(clients).where(eq(clients.id, id)).limit(1))[0]!;
  }
  const window = {
    cycleDate: derived.cycleDate,
    openedAt: input.openedAt || derived.openedAt,
    dueAt: input.dueAt || derived.dueAt,
    phase: "past_due" as const,
  };
  await ensureCycle(client.id, input.contactId, window, "missed", "ghl-branch", eventId);
  await db.insert(webhookEvents).values({ source: "ghl-missed", eventId, payload: input });
  await reassessClient(client.id);
  return { accepted: true, duplicate: false, eventId, cycleId: input.cycleId || derived.cycleId };
}

async function reassessClient(clientId: number) {
  const client = (await db.select().from(clients).where(eq(clients.id, clientId)).limit(1))[0];
  if (!client || client.status !== "active") return;
  const cycleRows = await db.select().from(cycles).where(eq(cycles.clientId, client.id)).orderBy(desc(cycles.cycleDate)).limit(1);
  const missedCheckIn = cycleRows[0]?.status === "missed";
  const started = client.startedOn ? new Date(`${client.startedOn}T00:00:00Z`) : null;
  const inFirst30Days = started ? Date.now() - started.getTime() <= 30 * 24 * 60 * 60 * 1000 : false;
  const daysSinceActivity = client.trainerizeUserId
    ? client.lastActivityAt
      ? Math.floor((Date.now() - client.lastActivityAt.getTime()) / 86_400_000)
      : 999
    : null;
  const daysUntilProgramEnd = client.endsOn
    ? Math.ceil((new Date(`${client.endsOn}T00:00:00Z`).getTime() - Date.now()) / 86_400_000)
    : null;
  const assessment = assessRisk({ missedCheckIn, daysSinceActivity, inFirst30Days, daysUntilProgramEnd });
  await db.update(clients).set({
    riskLevel: assessment.level,
    riskSummary: assessment.signals.join(". ") || null,
  }).where(eq(clients.id, client.id));
  const open = await db.select().from(cases).where(and(eq(cases.clientId, client.id), eq(cases.status, "open"))).limit(1);
  if (assessment.level === "clear") {
    if (open[0]) {
      await db.update(cases).set({ status: "resolved", resolvedAt: new Date() }).where(eq(cases.id, open[0].id));
      await db.update(tasks).set({ status: "done" }).where(and(eq(tasks.caseId, open[0].id), eq(tasks.status, "open")));
    }
    return;
  }
  const reason = assessment.signals.join(". ") || "Needs a look";
  let caseId = open[0]?.id;
  if (!open[0]) {
    const inserted = await db.insert(cases).values({
      clientId: client.id,
      status: "open",
      severity: assessment.level === "at_risk" ? "at_risk" : "watch",
      reason,
      signals: assessment.signals,
      openedAt: new Date(),
    });
    caseId = newId(inserted);
    const title = `Check on ${displayName(client)}`;
    const existingTask = await db.select().from(tasks).where(and(eq(tasks.clientId, client.id), eq(tasks.status, "open"), eq(tasks.title, title))).limit(1);
    if (!existingTask[0]) {
      await db.insert(tasks).values({
        clientId: client.id,
        caseId,
        title,
        notes: client.coachName ? `Coach on the roster: ${client.coachName}. ${reason}` : reason,
        dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        status: "open",
      });
    }
  } else {
    await db.update(cases).set({
      severity: assessment.level === "at_risk" ? "at_risk" : "watch",
      reason,
      signals: assessment.signals,
    }).where(eq(cases.id, open[0].id));
  }
  if (missedCheckIn && cycleRows[0]) {
    const prior = await db.select().from(insights).where(and(eq(insights.clientId, client.id), eq(insights.cycleId, cycleRows[0].id))).limit(1);
    if (!prior[0]) await writeInsight(client, cycleRows[0].id, assessment.signals);
  }
}

async function writeInsight(
  client: { id: number; firstName: string; lastName: string; email: string | null; coachName: string | null },
  cycleId: number,
  signals: string[],
) {
  const name = displayName(client);
  const signalText = signals.length ? `${signals.join(". ")}.` : "Something in the weekly rhythm slipped.";
  const fallback = `${name} needs a human check-in. ${signalText} ${client.coachName ? `${client.coachName} should send a short personal note today.` : "The desk should assign this to their coach today."} This is a plain summary because no model key is set.`;
  const result = await coachText(
    "You help JNK coaching coaches keep clients. Write 4 to 6 sentences for the coach, not the client. Do not invent numbers, injuries, or promises. No medical advice.",
    `Client: ${name}. Coach: ${client.coachName || "unassigned"}. Signals: ${signals.join("; ") || "none"}.`,
    fallback,
  );
  await db.insert(insights).values({
    clientId: client.id,
    cycleId,
    kind: "check-in",
    body: result.text,
    model: result.model,
    degraded: result.degraded ? 1 : 0,
  });
}

async function reassessRetention(): Promise<string> {
  const roster = await db.select().from(clients).where(eq(clients.status, "active"));
  for (const client of roster) await reassessClient(client.id);
  return `Reassessed ${roster.length} active clients`;
}

async function syncActivity(): Promise<string> {
  if (!env.trainerizeToken) return "Skipped: TRAINERIZE_API_TOKEN is not set";
  const users = await listTrainerizeUsers();
  const byEmail = new Map(users.filter((user) => user.email).map((user) => [user.email, user]));
  const roster = await db.select().from(clients);
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 86_400_000);
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);
  let linked = 0;
  let updated = 0;
  for (const client of roster) {
    const match = client.email ? byEmail.get(normalizeEmail(client.email)) : undefined;
    const userId = client.trainerizeUserId || match?.id;
    if (!userId) continue;
    if (!client.trainerizeUserId && match) {
      await db.update(clients).set({ trainerizeUserId: match.id }).where(eq(clients.id, client.id));
      linked += 1;
    }
    let workouts: Awaited<ReturnType<typeof recentWorkouts>>;
    try {
      workouts = await recentWorkouts(userId, startDate, endDate);
    } catch (error) {
      console.error(`[trainerize-activity] ${userId}: ${error instanceof Error ? error.message : error}`);
      continue;
    }
    const last = workouts.last ? new Date(workouts.last) : null;
    await db.insert(activity).values({
      clientId: client.id,
      snapshotDate: endDate,
      workoutsCompleted: workouts.count,
      lastWorkoutAt: last && Number.isFinite(last.getTime()) ? last : null,
      raw: { count: workouts.count, last: workouts.last },
    }).onDuplicateKeyUpdate({
      set: {
        workoutsCompleted: workouts.count,
        lastWorkoutAt: last && Number.isFinite(last.getTime()) ? last : null,
      },
    });
    if (last && Number.isFinite(last.getTime())) {
      await db.update(clients).set({ lastActivityAt: last }).where(eq(clients.id, client.id));
    }
    updated += 1;
  }
  return `Activity checked for ${updated} clients, newly linked ${linked}`;
}

export async function storeTrainerizeMessage(input: {
  messageId: string;
  threadId?: string | null;
  userId?: string | null;
  body?: string | null;
  fromName?: string | null;
  receivedAt?: string | null;
  raw?: unknown;
}) {
  const existing = await db.select().from(messages).where(eq(messages.externalMessageId, input.messageId)).limit(1);
  if (existing[0]) return { stored: false, duplicate: true };
  const client = input.userId
    ? (await db.select().from(clients).where(eq(clients.trainerizeUserId, input.userId)).limit(1))[0]
    : undefined;
  const receivedAt = input.receivedAt ? new Date(input.receivedAt) : new Date();
  await db.insert(messages).values({
    externalMessageId: input.messageId,
    threadId: input.threadId ?? null,
    clientId: client?.id ?? null,
    trainerizeUserId: input.userId ?? null,
    direction: "in",
    body: input.body ?? null,
    fromName: input.fromName ?? null,
    receivedAt: Number.isFinite(receivedAt.getTime()) ? receivedAt : new Date(),
    raw: input.raw ?? null,
  });
  if (client) {
    await db.update(clients).set({ lastMessageAt: new Date() }).where(eq(clients.id, client.id));
  }
  return { stored: true, duplicate: false };
}

async function syncMessages(): Promise<string> {
  const unlinked = await db.select().from(messages).where(isNull(messages.clientId)).limit(200);
  let linked = 0;
  for (const message of unlinked) {
    if (!message.trainerizeUserId) continue;
    const client = (await db.select().from(clients).where(eq(clients.trainerizeUserId, message.trainerizeUserId)).limit(1))[0];
    if (!client) continue;
    await db.update(messages).set({ clientId: client.id }).where(eq(messages.id, message.id));
    linked += 1;
  }
  if (!env.trainerizeToken) return `Linked ${linked} stored messages. Thread pull skipped: TRAINERIZE_API_TOKEN is not set`;
  const roster = (await db.select().from(clients).where(eq(clients.status, "active")))
    .filter((client) => client.trainerizeUserId && (!client.lastMessageAt || Date.now() - client.lastMessageAt.getTime() > 6 * 60 * 60 * 1000))
    .sort((left, right) => (left.lastMessageAt?.getTime() ?? 0) - (right.lastMessageAt?.getTime() ?? 0))
    .slice(0, 40);
  let pulled = 0;
  for (const client of roster) {
    if (!client.trainerizeUserId) continue;
    let threads: Awaited<ReturnType<typeof recentThreads>> = [];
    try {
      threads = await recentThreads(client.trainerizeUserId);
    } catch (error) {
      console.error(`[trainerize-messages] ${client.trainerizeUserId}: ${error instanceof Error ? error.message : error}`);
      continue;
    }
    for (const thread of threads) {
      const messageId = String(thread.messageID ?? thread.messageId ?? thread.lastMessageID ?? "");
      if (!messageId) continue;
      const stored = await storeTrainerizeMessage({
        messageId,
        threadId: String(thread.threadID ?? thread.threadId ?? "") || null,
        userId: client.trainerizeUserId,
        body: typeof thread.body === "string" ? thread.body : typeof thread.messageExcerpt === "string" ? thread.messageExcerpt : null,
        fromName: typeof thread.fromName === "string" ? thread.fromName : null,
        receivedAt: typeof thread.date === "string" ? thread.date : null,
        raw: thread,
      });
      if (stored.stored) pulled += 1;
    }
  }
  return `Linked ${linked} messages and stored ${pulled} new thread notes`;
}

export async function markCurrentCheckIn(clientId: number) {
  const client = (await db.select().from(clients).where(eq(clients.id, clientId)).limit(1))[0];
  if (!client) throw new Error("Client not found");
  const window = latestOpenedCycle(new Date(), env.accountTimeZone);
  await ensureCycle(client.id, client.ghlContactId, window, "completed", "coach");
  await db.update(clients).set({ lastCheckInAt: new Date() }).where(eq(clients.id, client.id));
  await reassessClient(client.id);
}

export async function draftForClient(clientId: number, createdBy: string) {
  const client = (await db.select().from(clients).where(eq(clients.id, clientId)).limit(1))[0];
  if (!client) throw new Error("Client not found");
  const name = client.firstName || displayName(client);
  const reason = client.riskSummary || "the weekly rhythm looks quiet";
  const fallback = `Hey ${name}, checking in. I noticed ${reason.charAt(0).toLowerCase()}${reason.slice(1)}. How is the week actually going? If something is in the way, tell me and we will adjust the plan.`;
  const result = await coachText(
    "Write a short Trainerize message a JNK coach can send. Warm, direct, under 70 words. No emojis, no medical advice, no invented stats. Do not mention that you are a model.",
    `Client first name: ${name}. Coach: ${client.coachName || "their coach"}. What we know: ${reason}.`,
    fallback,
  );
  const inserted = await db.insert(drafts).values({
    clientId,
    body: result.text,
    status: "draft",
    model: result.model,
    degraded: result.degraded ? 1 : 0,
    createdBy,
  });
  return { id: newId(inserted), ...result };
}

export async function seedHeadCoaches() {
  const emails = headCoachEmails(env.headCoachEmails);
  for (const email of emails) {
    await db.insert(memberships).values({ email, role: "head_coach", active: 1 }).onDuplicateKeyUpdate({
      set: { role: "head_coach", active: 1 },
    });
  }
}
