import { timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import mysql from "mysql2/promise";
import { ENV } from "./env";

export function cronRequestAuthorized(req: Request): boolean {
  const expected = ENV.cronSecret;
  if (!expected) return false;
  const header = req.header("x-cron-secret");
  const authorization = req.header("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : undefined;
  return secretsMatch(header, expected) || secretsMatch(bearer, expected);
}

function secretsMatch(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function withMysqlLock<T>(name: string, work: () => Promise<T>): Promise<{ skipped: true } | { skipped: false; value: T }> {
  if (!process.env.DATABASE_URL) throw new Error("Database is unavailable");
  const connection = await mysql.createConnection(process.env.DATABASE_URL);
  try {
    const [rows] = await connection.query("SELECT GET_LOCK(?, 0) AS locked", [`jnkcare:${name}`]);
    const locked = Array.isArray(rows) && Number((rows[0] as { locked?: number } | undefined)?.locked) === 1;
    if (!locked) return { skipped: true };
    try {
      return { skipped: false, value: await work() };
    } finally {
      await connection.query("SELECT RELEASE_LOCK(?)", [`jnkcare:${name}`]);
    }
  } finally {
    await connection.end();
  }
}

const JOBS = [
  { name: "ghl-roster", everyMs: 2 * 60 * 60 * 1000 },
  { name: "checkins", everyMs: 15 * 60 * 1000 },
  { name: "retention", everyMs: 30 * 60 * 1000 },
  { name: "trainerize", everyMs: 60 * 60 * 1000 },
  { name: "trainerize-messages", everyMs: 5 * 60 * 1000 },
] as const;

const ZOOM_JOB = { name: "zoom" as const, everyMs: 6 * 60 * 60 * 1000 };

export type ScheduledJobName = (typeof JOBS)[number]["name"] | "zoom";

/** Zoom is always on the timer. Each tick re-reads ZOOM_SYNC_ENABLED and does nothing until it is exactly true. */
export function schedulerJobs() {
  return [...JOBS, ZOOM_JOB];
}

export function schedulerStatus(result: unknown): string {
  if (!result || typeof result !== "object") return "finished";
  const status = (result as { status?: unknown }).status;
  if (
    status === "healthy" ||
    status === "error" ||
    status === "awaiting_setup" ||
    status === "disabled" ||
    status === "configured" ||
    status === "partial" ||
    status === "skipped"
  ) return status;
  return "finished";
}

export async function runScheduledJob(name: ScheduledJobName): Promise<{ skipped: boolean; result?: unknown }> {
  if (name === "zoom" && process.env.ZOOM_SYNC_ENABLED !== "true") {
    return { skipped: false, result: { status: "disabled" } };
  }
  const locked = await withMysqlLock(name, () => executeScheduledJob(name));
  if (locked.skipped) return { skipped: true };
  return { skipped: false, result: locked.value };
}

async function executeScheduledJob(name: ScheduledJobName): Promise<unknown> {
  if (name === "ghl-roster") {
    const { refreshGhlRosterIfNeeded } = await import("../retention/monitor");
    return refreshGhlRosterIfNeeded();
  }
  if (name === "checkins") {
    const { runScheduledCheckinWork } = await import("../retention/routes");
    return runScheduledCheckinWork();
  }
  if (name === "retention") {
    const { runBoundedReassessment } = await import("../retention/service");
    return runBoundedReassessment(100);
  }
  if (name === "trainerize") {
    const { syncTrainerizeReadOnly } = await import("../integrations/trainerize");
    return syncTrainerizeReadOnly();
  }
  if (name === "zoom") {
    const { syncZoomAttendance } = await import("../retention/zoomSync");
    return syncZoomAttendance();
  }
  const { processTrainerizeMessageQueue } = await import("../retention/trainerizeMessages");
  const result = await processTrainerizeMessageQueue();
  return { ...result, messageState: result.status, status: result.status === "error" ? "error" : "healthy" };
}

export function startScheduler() {
  if (process.env.SCHEDULER_ENABLED === "false") {
    console.log("[scheduler] off");
    return;
  }
  const jobs = schedulerJobs();
  console.log(`[scheduler] on zoom=${process.env.ZOOM_SYNC_ENABLED === "true" ? "on" : "off"}`);
  jobs.forEach((job, index) => {
    const tick = () => {
      void runScheduledJob(job.name).then(outcome => {
        const status = outcome.skipped ? "skipped" : schedulerStatus(outcome.result);
        console.log(`[scheduler] ${job.name} ${status}`);
      }).catch(error => {
        console.error(`[scheduler] ${job.name} failed`, safeSchedulerError(error));
      });
    };
    setTimeout(() => {
      tick();
      setInterval(tick, job.everyMs);
    }, (index + 1) * 20_000);
  });
}

function safeSchedulerError(error: unknown): string {
  const message = error instanceof Error ? error.message : "failed";
  if (/mysql:|bearer|token|secret|password|authorization/i.test(message)) return "failed";
  return message.replace(/[\r\n]+/g, " ").slice(0, 160);
}
