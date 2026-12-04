/**
 * Pure setup gates for Settings source rows. These do not read credentials,
 * survey answers, or attendance reports.
 */
export const VERIFIED_CHECKIN_TIME_ZONE = "US/Central";

export function verifiedCheckinMonitorReady(config: unknown, baseline: unknown): boolean {
  if (!config || typeof config !== "object" || Array.isArray(config)) return false;
  if (!baseline || typeof baseline !== "object" || Array.isArray(baseline)) return false;
  const configRecord = config as Record<string, unknown>;
  const baselineRecord = baseline as Record<string, unknown>;
  return configRecord.active === true
    && configRecord.timeZone === VERIFIED_CHECKIN_TIME_ZONE
    && configRecord.weekly === true
    && configRecord.biweekly === true
    && typeof baselineRecord.at === "string"
    && Number.isFinite(Date.parse(baselineRecord.at));
}

export function checkinSourceWhenUnstored(ready: boolean): {
  status: "configured" | "awaiting_setup";
  description: string;
} {
  if (ready) {
    return {
      status: "configured",
      description:
        "Verified Wednesday 05:00–Thursday 00:00 account-timezone monitoring is on. Waiting for a completed survey read. Monthly schedules do not produce misses.",
    };
  }
  return {
    status: "awaiting_setup",
    description:
      "Awaiting the verified account-timezone calendar, monitoring baseline and successful complete source read. Unknown monthly schedules never produce misses.",
  };
}

export function zoomSourceWhenUnstored(enabled: boolean): {
  status: "configured" | "awaiting_setup";
  description: string;
} {
  if (enabled) {
    return {
      status: "configured",
      description:
        "Read-only attendance for four allowlisted group calls is enabled. Waiting for a completed sync. Missing reports are not absences.",
    };
  }
  return {
    status: "awaiting_setup",
    description:
      "Read-only attendance for four allowlisted group calls. The sync stays off until ZOOM_SYNC_ENABLED=true. Missing reports are not absences.",
  };
}
