import { TRPCError } from "@trpc/server";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  comparePulseRows,
  pulseVisibleTo,
  scoreClient,
  selectRecentCheckins,
  UNASSIGNED_COACH_ID,
  UNASSIGNED_COACH_LABEL,
  communicationScoreInput,
  zoomFactsForScore,
  type ScoreInput,
} from "@shared/clientScore";
import { CLIENT_SCORE_CONFIG, communicationScoreEnabled } from "@shared/scoreConfig";
import { pulseSummary, toPulseRow, type PulseDetail, type PulseNote, type PulsePage } from "@shared/pulse";
import {
  retentionActivityAggregates,
  retentionCases,
  retentionCheckinCycles,
  retentionClients,
  retentionEvidence,
  retentionInterventions,
  retentionMemberships,
  retentionOutreachNotes,
  retentionClientSourceIds,
  retentionSourceHealth,
  retentionSourceOwnerMappings,
  retentionTrainerizeMessageKeys,
  retentionTrainerizeMessageTexts,
  retentionZoomAttendance,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { ENV } from "../_core/env";
import type { LiveAccess } from "./access";
import { isEligibleForActiveRetentionWork } from "./service";
import { hasConfirmedSeriousIntent, hasWorseningCorroboration, consecutiveScheduledMisses } from "./rules";
import { easternDate } from "./zoomSchedule";
import { activityRatio } from "../integrations/trainerizeCalendar";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;

function latestActivity<T extends { observedAt: Date }>(rows: T[]): T | null {
  return rows.sort((left, right) => right.observedAt.getTime() - left.observedAt.getTime())[0] ?? null;
}

function requireDb(db: Database | null): Database {
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database is unavailable." });
  return db;
}

export async function getPulse(
  access: LiveAccess,
  _input: { view?: "head" | "coach"; coachId?: string }
): Promise<PulsePage> {
  const details = await loadPulse(access);
  return pageFrom(details, access.role === "head_coach" ? "head_coach" : "coach");
}

export async function getPulseForMode(
  access: LiveAccess | null,
  input: { mode: "live"; view?: "head" | "coach"; coachId?: string }
): Promise<PulsePage> {
  if (!access) throw new TRPCError({ code: "UNAUTHORIZED", message: "A signed-in staff identity is required." });
  return getPulse(access, input);
}

export async function getPulseClientForMode(
  access: LiveAccess | null,
  input: { mode: "live"; clientId: string; view?: "head" | "coach"; coachId?: string }
): Promise<PulseDetail> {
  if (!access) throw new TRPCError({ code: "UNAUTHORIZED", message: "A signed-in staff identity is required." });
  return getPulseClient(access, input.clientId);
}

export async function getPulseClient(access: LiveAccess, clientId: string): Promise<PulseDetail> {
  const details = await loadPulse(access);
  const detail = details.find(item => item.clientId === clientId);
  if (!detail) throw new TRPCError({ code: "NOT_FOUND", message: "Client not found in your authorized scope." });
  return detail;
}

export async function addPulseNote(
  access: LiveAccess,
  input: { clientId: string; note: string; followUpDue: Date | null }
): Promise<PulseDetail> {
  const db = requireDb(await getDb());
  const existing = await getPulseClient(access, input.clientId);
  const note = input.note.trim();
  if (!note || note.length > 500) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Write a short outreach note." });
  }
  await db.insert(retentionOutreachNotes).values({
    id: randomUUID(),
    clientId: existing.clientId,
    authorName: access.name.slice(0, 160) || "Coach",
    notedAt: new Date(),
    note,
    followUpDue: input.followUpDue,
  });
  return getPulseClient(access, input.clientId);
}

async function loadPulse(access: LiveAccess): Promise<PulseDetail[]> {
  const db = requireDb(await getDb());
  const active = (await db.select().from(retentionClients)).filter(isEligibleForActiveRetentionWork);
  const clients = access.role === "head_coach"
    ? active
    : active.filter(client => pulseVisibleTo({ role: "coach", coachId: access.coachId }, client));
  if (!clients.length) return [];
  const ids = clients.map(client => client.id);
  const [cycles, cases, evidence, interventions, notes, zoomRows, activityRows, healthRows, names, messageTimes, trainerizeLinks, messageKeys] = await Promise.all([
    db.select().from(retentionCheckinCycles).where(inArray(retentionCheckinCycles.clientId, ids)),
    db.select({
      clientId: retentionCases.clientId,
      confirmedIntent: retentionCases.confirmedIntent,
      followUpDue: retentionCases.followUpDue,
    }).from(retentionCases).where(inArray(retentionCases.clientId, ids)),
    db.select({
      clientId: retentionEvidence.clientId,
      type: retentionEvidence.type,
      confirmed: retentionEvidence.confirmed,
      at: retentionEvidence.at,
    }).from(retentionEvidence).where(and(inArray(retentionEvidence.clientId, ids), eq(retentionEvidence.confirmed, true))),
    db.select({
      clientId: retentionInterventions.clientId,
      at: retentionInterventions.at,
    }).from(retentionInterventions).where(inArray(retentionInterventions.clientId, ids)),
    db.select().from(retentionOutreachNotes).where(inArray(retentionOutreachNotes.clientId, ids)),
    db.select().from(retentionZoomAttendance).where(inArray(retentionZoomAttendance.clientId, ids)),
    db.select().from(retentionActivityAggregates).where(and(
      inArray(retentionActivityAggregates.clientId, ids),
      eq(retentionActivityAggregates.source, "trainerize"),
    )),
    db.select().from(retentionSourceHealth).where(inArray(retentionSourceHealth.source, ["zoom", "trainerize_messages"])),
    coachNames(db, [...new Set(clients.map(client => client.coachId))]),
    // Verified client-authored direct messages only. The text column is not read.
    // Coach replies, attachments, and group messages are not in this table.
    communicationScoreEnabled()
      ? db.select({
          clientId: retentionTrainerizeMessageTexts.clientId,
          messageAt: retentionTrainerizeMessageTexts.messageAt,
        }).from(retentionTrainerizeMessageTexts).where(inArray(retentionTrainerizeMessageTexts.clientId, ids))
      : Promise.resolve([]),
    communicationScoreEnabled()
      ? db.select({ clientId: retentionClientSourceIds.clientId })
          .from(retentionClientSourceIds)
          .where(and(inArray(retentionClientSourceIds.clientId, ids), eq(retentionClientSourceIds.source, "trainerize")))
      : Promise.resolve([]),
    communicationScoreEnabled() && ENV.trainerizeGroupId
      ? db.select({ issuedAt: retentionTrainerizeMessageKeys.issuedAt })
          .from(retentionTrainerizeMessageKeys)
          .where(and(
            eq(retentionTrainerizeMessageKeys.groupId, ENV.trainerizeGroupId),
            eq(retentionTrainerizeMessageKeys.activeGroupId, ENV.trainerizeGroupId),
            isNull(retentionTrainerizeMessageKeys.revokedAt),
          ))
          .limit(1)
      : Promise.resolve([]),
  ]);

  const zoomHealth = healthRows.find(row => row.source === "zoom");
  const messageHealth = healthRows.find(row => row.source === "trainerize_messages");
  const messageFresh = Boolean(
    messageHealth?.status === "healthy" &&
      messageHealth.lastSuccessAt &&
      Date.now() - messageHealth.lastSuccessAt.getTime() <= CLIENT_SCORE_CONFIG.communicationSourceFreshHours * 60 * 60 * 1000
  );
  const matchedTrainerize = new Set(trainerizeLinks.map(row => row.clientId));
  const webhookLiveAt = messageKeys[0]?.issuedAt.toISOString() ?? null;
  const fresh = Boolean(
    zoomHealth?.status === "healthy" &&
      zoomHealth.lastSuccessAt &&
      Date.now() - zoomHealth.lastSuccessAt.getTime() <= CLIENT_SCORE_CONFIG.zoomFreshHours * 60 * 60 * 1000
  );
  const today = easternDate(new Date()) ?? new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();
  const communicationEnabled = communicationScoreEnabled();

  return clients.map(client => {
    const clientCycles = cycles.filter(cycle => cycle.clientId === client.id);
    const checkins = selectRecentCheckins(
      clientCycles.map(cycle => ({
        status: cycle.status,
        dueAt: cycle.dueAt.toISOString(),
        cadence: cycle.cadence,
      })),
      client.cadence,
      CLIENT_SCORE_CONFIG.checkinCycles
    );
    const reliable = clientCycles
      .filter(cycle => cycle.cadence === client.cadence && cycle.status !== "scheduled" && cycle.status !== "unknown")
      .map(cycle => ({ dueAt: cycle.dueAt, status: cycle.status as "completed" | "missed" | "late" | "unknown" }));
    const caseRow = cases.find(item => item.clientId === client.id);
    const clientEvidence = evidence
      .filter(item => item.clientId === client.id)
      .map(item => ({ type: item.type, confirmed: item.confirmed, at: item.at }));
    const forceRed = hasConfirmedSeriousIntent(caseRow?.confirmedIntent, clientEvidence)
      ? "serious" as const
      : hasWorseningCorroboration(clientEvidence)
        ? "worsening" as const
        : null;
    const facts = zoomRows
      .filter(row => row.clientId === client.id)
      .map(row => ({ callDate: row.callDate, attended: row.attended }));
    const clientMessages = messageTimes.filter(row => row.clientId === client.id);
    const lastMessage = latestTime(clientMessages.map(row => row.messageAt));
    const timeKnown = !(clientMessages.length > 0 && !lastMessage);
    const activity = latestActivity(activityRows.filter(row => row.clientId === client.id));
    const activityFresh = Boolean(activity && Date.now() - activity.observedAt.getTime() <= CLIENT_SCORE_CONFIG.workoutsWindowDays * 86_400_000);
    const scoreInput: ScoreInput = {
      workouts: activityRatio({
        fresh: activityFresh,
        seen: Boolean(activity),
        completed: activity?.trackedWorkouts ?? 0,
        programmed: (activity?.trackedWorkouts ?? 0) + (activity?.pastScheduledWorkouts ?? 0),
      }),
      habits: activityRatio({
        fresh: activityFresh,
        seen: Boolean(activity?.habitsSeen),
        completed: activity?.habitsTracked ?? 0,
        programmed: (activity?.habitsTracked ?? 0) + (activity?.habitsPastScheduled ?? 0),
      }),
      checkins,
      zoom: zoomFactsForScore({
        fresh,
        startDate: client.startDate ? easternDate(client.startDate) : null,
        today,
        windowDays: CLIENT_SCORE_CONFIG.zoomWindowDays,
        facts,
      }),
      communication: communicationEnabled
        ? communicationScoreInput({
            sourceFresh: messageFresh,
            matched: matchedTrainerize.has(client.id),
            clientStartedAt: client.startDate ? client.startDate.toISOString() : null,
            webhookLiveAt,
            lastMessageAt: lastMessage,
            timeKnown,
            now: nowIso,
          })
        : { enabled: false },
      progress: { connected: false },
      community: { connected: false },
      consecutiveCheckinMisses: consecutiveScheduledMisses(reliable),
      forceRed,
    };
    const scored = scoreClient(scoreInput);
    const clientNotes = notes
      .filter(note => note.clientId === client.id)
      .sort((left, right) => right.notedAt.getTime() - left.notedAt.getTime());
    const contactTimes = [
      ...clientNotes.map(note => note.notedAt),
      ...interventions.filter(item => item.clientId === client.id).map(item => item.at),
    ];
    const lastContact = contactTimes.sort((left, right) => right.getTime() - left.getTime())[0] ?? null;
    const notedFollowUp = clientNotes.find(note => note.followUpDue)?.followUpDue ?? null;
    const unassigned = client.coachId === UNASSIGNED_COACH_ID;
    return {
      clientId: client.id,
      clientName: client.displayName,
      coachId: client.coachId,
      coachName: unassigned ? UNASSIGNED_COACH_LABEL : names.get(client.coachId) ?? "Assigned coach",
      unassigned,
      score: scored.score,
      band: scored.band,
      reason: scored.reason,
      daysSinceContact: lastContact ? Math.floor((Date.now() - lastContact.getTime()) / 86_400_000) : null,
      lastContactAt: lastContact ? lastContact.toISOString() : null,
      followUpDue: (notedFollowUp ?? caseRow?.followUpDue ?? null)?.toISOString() ?? null,
      available: scored.available,
      weightTotal: scored.weightTotal,
      categories: scored.categories,
      notes: clientNotes.map(toNote),
    };
  });
}

function toNote(note: typeof retentionOutreachNotes.$inferSelect): PulseNote {
  return {
    id: note.id,
    authorName: note.authorName,
    notedAt: note.notedAt.toISOString(),
    note: note.note,
    followUpDue: note.followUpDue ? note.followUpDue.toISOString() : null,
  };
}

function latestTime(values: (Date | null)[]): string | null {
  const times = values.filter((value): value is Date => value instanceof Date);
  if (!times.length) return null;
  return times.sort((left, right) => right.getTime() - left.getTime())[0]?.toISOString() ?? null;
}

async function coachNames(db: Database, coachIds: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!coachIds.length) return names;
  const mappings = await db
    .select({
      coachId: retentionSourceOwnerMappings.coachId,
      label: retentionSourceOwnerMappings.sourceOwnerLabel,
    })
    .from(retentionSourceOwnerMappings)
    .where(and(
      eq(retentionSourceOwnerMappings.source, "ghl"),
      eq(retentionSourceOwnerMappings.active, true),
      inArray(retentionSourceOwnerMappings.coachId, coachIds)
    ));
  for (const mapping of mappings) names.set(mapping.coachId, mapping.label);
  const missing = coachIds.filter(id => id !== UNASSIGNED_COACH_ID && !names.has(id));
  if (missing.length) {
    const members = await db
      .select({ coachId: retentionMemberships.coachId, name: retentionMemberships.name })
      .from(retentionMemberships)
      .where(inArray(retentionMemberships.coachId, missing));
    for (const member of members) if (member.coachId && !names.has(member.coachId)) names.set(member.coachId, member.name);
  }
  return names;
}

function pageFrom(details: PulseDetail[], role: "head_coach" | "coach"): PulsePage {
  const rows = details.map(toPulseRow).sort(comparePulseRows);
  const coaches = new Map<string, string>();
  for (const row of rows) coaches.set(row.coachId, row.coachName);
  if (role === "head_coach") coaches.set(UNASSIGNED_COACH_ID, UNASSIGNED_COACH_LABEL);
  return {
    mode: "live",
    role,
    rows,
    coaches: [...coaches].map(([id, name]) => ({ id, name })),
    summary: pulseSummary(rows),
    notice:
      "A color needs at least 60 of 100 points connected. Missing data is left out, not scored as zero. Zoom sync runs only when ZOOM_SYNC_ENABLED=true. Communication scoring is off unless COMMUNICATION_SCORE_ENABLED=true. When it is on, no verified client message for more than 7 days scores that category at 0 and does not force red by itself.",
  };
}
