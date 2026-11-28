import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import {
  retentionCases,
  retentionClients,
  retentionSettings,
  retentionSourceHealth,
  retentionSourceOwnerMappings,
  retentionSyncRuns,
} from "../../drizzle/schema";
import {
  CSM_CANONICAL_REASON_RULES,
  CSM_SOURCE_NAMES,
  type CsmReadSnapshot,
} from "./csmExportContract";
import type { CsmPageRequest } from "./csmExport";

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** Exactly mirrors active eligibility + rosterPresence(...) !== false.
 * JSON boolean false excludes only a GHL snapshot; missing/null/nonboolean
 * markers are not cancellations. COALESCE prevents SQL NULL from hiding legacy rows.
 */
export function csmActiveClientFilter(): SQL {
  return and(
    eq(retentionClients.eligibility, "active"),
    sql`not (
      coalesce(cast(json_unquote(json_extract(${retentionClients.sourceSnapshot}, '$.source')) as binary) = cast('ghl' as binary), 0)
      and coalesce(json_type(json_extract(${retentionClients.sourceSnapshot}, '$.rosterPresent')) = 'BOOLEAN', 0)
      and coalesce(json_unquote(json_extract(${retentionClients.sourceSnapshot}, '$.rosterPresent')) = 'false', 0)
    )`
  )!;
}

/** Project a code in SQL; no unrestricted reason text leaves the database. */
export function csmSafeReasonCodeSql(): SQL<string | null> {
  const branches = CSM_CANONICAL_REASON_RULES.map(rule => sql`
    when ${retentionCases.riskLevel} = ${rule.riskLevel}
      and cast(${retentionCases.reason} as binary) = cast(${rule.reason} as binary)
      then ${rule.code}
  `);
  return sql<string | null>`case
    when ${retentionCases.id} is null then null
    when ${retentionCases.riskLevel} = 'YELLOW'
      and ${retentionCases.consecutiveMisses} >= 2
      and cast(${retentionCases.reason} as binary) = cast(concat(${retentionCases.consecutiveMisses}, ' consecutive scheduled check-ins were missed.') as binary)
      then 'REPEATED_SCHEDULED_MISSES'
    ${sql.join(branches, sql` `)}
    else 'DASHBOARD_REVIEW'
  end`;
}

export function csmClientPageQuery(db: Database, request: CsmPageRequest) {
  const forward = request.afterId === null
    ? undefined
    : sql`cast(${retentionClients.id} as binary) > cast(${request.afterId} as binary)`;
  return db.select({
    clientId: retentionClients.id,
    clientName: retentionClients.displayName,
    coachId: retentionClients.coachId,
    coachLabel: retentionSourceOwnerMappings.sourceOwnerLabel,
    ownerKind: sql<unknown>`json_unquote(json_extract(${retentionClients.sourceSnapshot}, '$.sourceOwnerKind'))`,
    coachOrigin: sql<unknown>`json_unquote(json_extract(${retentionClients.sourceSnapshot}, '$.coachOrigin.origin'))`,
    caseId: retentionCases.id,
    riskLevel: retentionCases.riskLevel,
    safeReasonCode: csmSafeReasonCodeSql(),
    followUpDue: retentionCases.followUpDue,
    rosterImportedAt: sql<unknown>`json_unquote(json_extract(${retentionClients.sourceSnapshot}, '$.rosterImportedAt'))`,
    caseUpdatedAt: retentionCases.updatedAt,
  })
    .from(retentionClients)
    .leftJoin(retentionCases, eq(retentionCases.clientId, retentionClients.id))
    .leftJoin(retentionSourceOwnerMappings, and(
      eq(retentionSourceOwnerMappings.coachId, retentionClients.coachId),
      eq(retentionSourceOwnerMappings.source, "ghl"),
      eq(retentionSourceOwnerMappings.active, true),
    ))
    .where(and(csmActiveClientFilter(), forward))
    .orderBy(sql`cast(${retentionClients.id} as binary)`)
    .limit(request.limit + 1);
}

export function csmSourceHealthQuery(db: Database) {
  return db.select({
    source: retentionSourceHealth.source,
    status: retentionSourceHealth.status,
    lastSuccessAt: retentionSourceHealth.lastSuccessAt,
  }).from(retentionSourceHealth)
    .where(inArray(retentionSourceHealth.source, [...CSM_SOURCE_NAMES]))
    .limit(CSM_SOURCE_NAMES.length);
}

export function csmCoverageSettingsQuery(db: Database) {
  return db.select({
    key: retentionSettings.key,
    active: sql<unknown>`json_extract(${retentionSettings.value}, '$.active')`,
    weekly: sql<unknown>`json_extract(${retentionSettings.value}, '$.weekly')`,
    biweekly: sql<unknown>`json_extract(${retentionSettings.value}, '$.biweekly')`,
    baselineAt: sql<unknown>`json_unquote(json_extract(${retentionSettings.value}, '$.at'))`,
    importedAt: sql<unknown>`json_unquote(json_extract(${retentionSettings.value}, '$.importedAt'))`,
  }).from(retentionSettings)
    .where(inArray(retentionSettings.key, ["verified_checkin_monitor", "monitoring_started_at", "tracker_coach_baseline"]))
    .limit(3);
}

export function csmLatestMonitorRunQuery(db: Database) {
  return db.select({
    status: retentionSyncRuns.status,
    finishedAt: retentionSyncRuns.finishedAt,
  }).from(retentionSyncRuns)
    .where(and(eq(retentionSyncRuns.source, "checkin_monitor"), eq(retentionSyncRuns.runKind, "read_only_survey_cycle_monitor")))
    .orderBy(desc(retentionSyncRuns.startedAt), desc(retentionSyncRuns.id))
    .limit(1);
}

/** Driver JSON scalar booleans can arrive as JSON text or native booleans.
 * Do not accept numeric 0/1 or other strings as verified configuration flags.
 */
export function csmJsonBoolean(value: unknown): boolean | null {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return null;
}

export async function readCsmPage(request: CsmPageRequest, suppliedDb?: Database): Promise<CsmReadSnapshot> {
  if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 200 ||
      request.afterId !== null && !/^[A-Za-z0-9_-]{1,40}$/.test(request.afterId)) {
    throw new Error("Invalid feed request.");
  }
  const db = suppliedDb ?? await getDb();
  if (!db) throw new Error("Feed unavailable.");
  const [clientRows, sourceRows, settingsRows, runRows] = await Promise.all([
    csmClientPageQuery(db, request),
    csmSourceHealthQuery(db),
    csmCoverageSettingsQuery(db),
    csmLatestMonitorRunQuery(db),
  ]);
  const monitor = settingsRows.find(row => row.key === "verified_checkin_monitor");
  const baseline = settingsRows.find(row => row.key === "monitoring_started_at");
  const tracker = settingsRows.find(row => row.key === "tracker_coach_baseline");
  return {
    clientRows,
    sourceRows,
    settings: {
      monitoringEnabled: csmJsonBoolean(monitor?.active),
      monitoringStartedAt: baseline?.baselineAt ?? null,
      weeklyEnabled: csmJsonBoolean(monitor?.weekly),
      biweeklyEnabled: csmJsonBoolean(monitor?.biweekly),
      trackerImportedAt: tracker?.importedAt ?? null,
    },
    monitorRun: runRows[0] ?? null,
  };
}
