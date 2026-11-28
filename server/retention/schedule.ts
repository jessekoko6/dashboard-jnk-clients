export const RETENTION_SCHEDULE_NAME = "jnk-retention-reassessment";

/**
 * Recurring work runs inside the server process. External callers post to
 * /api/scheduled/* with CRON_SECRET. These helpers no longer register a remote job.
 */
export async function registerRetentionReassessmentSchedule(): Promise<{ taskUid: string; nextExecutionAt?: string | null }> {
  return { taskUid: "in-process", nextExecutionAt: null };
}

export async function unregisterRetentionReassessmentSchedule(): Promise<void> {
  return;
}
