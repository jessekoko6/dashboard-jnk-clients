import { randomUUID } from "node:crypto";
import { retentionClients, retentionZoomAttendance } from "../../drizzle/schema";
import { getDb } from "../db";
import {
  listParticipantRows,
  listPastInstances,
  readZoomCredentials,
  requestZoomToken,
  ZoomReadError,
} from "../integrations/zoomClient";
import { addCalendarDays } from "@shared/calendarDates";
import { CLIENT_SCORE_CONFIG, zoomSyncEnabled } from "@shared/scoreConfig";
import { isEligibleForActiveRetentionWork, setSourceHealth } from "./service";
import {
  classifyAttendance,
  mergeAttendance,
  normalizeReportEmail,
  type Attendance,
} from "./zoomMatch";
import { easternDate, heldCallFromStart, ZOOM_GROUP_CALLS } from "./zoomSchedule";

const SOURCE = "zoom";

export type ZoomSyncResult = {
  status: "disabled" | "awaiting_setup" | "healthy" | "error";
  heldCalls: number;
  message: string;
};

type FetchImpl = typeof fetch;
type Report = Awaited<ReturnType<typeof listParticipantRows>>;

/**
 * Read past instances and participant reports for the allowlist only.
 * Stores client id, call date, attended yes/no/unknown, and the sync time.
 * Does nothing unless ZOOM_SYNC_ENABLED=true.
 */
export async function syncZoomAttendance(options?: {
  fetchImpl?: FetchImpl;
  now?: Date;
  env?: NodeJS.ProcessEnv;
}): Promise<ZoomSyncResult> {
  const env = options?.env ?? process.env;
  if (!zoomSyncEnabled(env)) {
    return { status: "disabled", heldCalls: 0, message: "Zoom sync is off." };
  }
  const db = await getDb();
  if (!db) return { status: "error", heldCalls: 0, message: "Zoom attendance sync failed." };
  if (!readZoomCredentials(env)) {
    await setSourceHealth(db, SOURCE, "awaiting_setup", "Zoom credentials are not configured.", { lastError: null });
    return { status: "awaiting_setup", heldCalls: 0, message: "Zoom credentials are not configured." };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const now = options?.now ?? new Date();
  try {
    const auth = await requestZoomToken(env, fetchImpl);
    if (auth.scopes !== "pass") {
      await setSourceHealth(db, SOURCE, "error", "Zoom read scopes were not confirmed.", {
        lastError: "Zoom authentication succeeded, but the two approved read scopes were not confirmed.",
      });
      return { status: "error", heldCalls: 0, message: "Zoom read scopes were not confirmed." };
    }
    const today = easternDate(now);
    if (!today) throw new ZoomReadError("incomplete");
    const windowStart = addCalendarDays(today, -CLIENT_SCORE_CONFIG.zoomWindowDays);
    const held: { meetingId: string; callDate: string; uuid: string }[] = [];
    for (const series of ZOOM_GROUP_CALLS) {
      const instances = await listPastInstances(fetchImpl, auth.token, series.meetingId);
      for (const instance of instances) {
        const call = heldCallFromStart(series, instance.startTime);
        if (!call || call.callDate < windowStart || call.callDate > today) continue;
        held.push({ meetingId: series.meetingId, callDate: call.callDate, uuid: instance.uuid });
      }
    }

    const reports = new Map<string, Report>();
    for (const call of held) {
      try {
        reports.set(call.uuid, await listParticipantRows(fetchImpl, auth.token, call.uuid));
      } catch (error) {
        if (error instanceof ZoomReadError && error.code === "unavailable") throw new ZoomReadError("incomplete");
        throw error;
      }
    }

    const clients = (await db.select().from(retentionClients)).filter(isEligibleForActiveRetentionWork);
    const counts = new Map<string, number>();
    for (const client of clients) {
      const email = normalizeReportEmail(client.email);
      if (!email) continue;
      counts.set(email, (counts.get(email) ?? 0) + 1);
    }

    const callKeys = [...new Set(held.map(call => `${call.meetingId}|${call.callDate}`))];
    const rows: { clientId: string; meetingId: string; callDate: string; attended: Attendance }[] = [];
    for (const key of callKeys) {
      const [meetingId, callDate] = key.split("|");
      const matching = held.filter(call => call.meetingId === meetingId && call.callDate === callDate);
      for (const client of clients) {
        const outcomes = matching.map(call => {
          const report = reports.get(call.uuid);
          return classifyAttendance({
            complete: report?.complete ?? false,
            rows: report?.rows ?? [],
            clientEmail: client.email,
            activeEmailCounts: counts,
          });
        });
        rows.push({
          clientId: client.id,
          meetingId: meetingId ?? "",
          callDate: callDate ?? "",
          attended: mergeAttendance(outcomes),
        });
      }
    }

    const syncedAt = new Date();
    await db.transaction(async tx => {
      await tx.delete(retentionZoomAttendance);
      for (let index = 0; index < rows.length; index += 200) {
        const batch = rows.slice(index, index + 200).map(row => ({
          id: randomUUID(),
          clientId: row.clientId,
          meetingId: row.meetingId,
          callDate: row.callDate,
          attended: row.attended,
          sourceSyncedAt: syncedAt,
        }));
        if (batch.length) await tx.insert(retentionZoomAttendance).values(batch);
      }
    });
    await setSourceHealth(db, SOURCE, "healthy", "Read-only Zoom attendance for the allowlisted group calls.", {
      lastSuccessAt: syncedAt,
      lastError: null,
    });
    return { status: "healthy", heldCalls: callKeys.length, message: "Zoom attendance sync finished." };
  } catch (error) {
    const detail = safeZoomError(error);
    try {
      await setSourceHealth(db, SOURCE, "error", "Zoom attendance sync failed. No absence was inferred.", {
        lastError: detail,
      });
    } catch {
      // Keep the fixed result if the health row cannot be saved.
    }
    return { status: "error", heldCalls: 0, message: detail };
  }
}

function safeZoomError(error: unknown): string {
  if (!(error instanceof ZoomReadError)) return "Zoom attendance sync failed.";
  if (error.code === "auth") return "Zoom authentication failed.";
  if (error.code === "unavailable") return "An allowlisted group call was not visible to this Zoom app. No absence was recorded.";
  if (error.code === "incomplete") return "A Zoom report was incomplete, so attendance was not updated.";
  if (error.code === "rejected") return "A Zoom request was outside the allowlist.";
  return "Zoom attendance sync failed.";
}
