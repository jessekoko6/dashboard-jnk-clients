import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  retentionCases,
  retentionClientSourceIds,
  retentionClients,
  retentionSettings,
  retentionSourceHealth,
  retentionSourceOwnerMappings,
} from "../drizzle/schema";
import { getDb } from "../server/db";
import {
  deriveSourceCoachId,
  HEAD_ONLY_UNASSIGNED_COACH_ID,
} from "../server/integrations/ghl";
import {
  isCurrentGhlSnapshot,
  makeTrackerCoachBaselineSetting,
  parseClientTrackerValues,
  planTrackerCoachBaseline,
  TRACKER_COACH_BASELINE_SETTINGS_KEY,
  type CurrentGhlClient,
  type TrackerBaselinePlan,
  type TrackerCoachBaselineSetting,
} from "../server/retention/trackerBaseline";

const SPREADSHEET_ID = "1yRZrLxTzN6Xvxjpv2Sj-V4LOkUKVXtk2liTTk_hTGbc";
const TRACKER_SOURCE = "client_tracker";
const GHL_SOURCE = "ghl";
const GHL_ROSTER_SNAPSHOT_SOURCE = "ghl";
const SHEET_RANGE = "Active Clients!A:Z";
const MAX_GWS_OUTPUT_BYTES = 2_000_000;

type GwsValueResponse = { values?: unknown };

type AggregateOutput = {
  status: "applied" | "already_applied" | "failed";
  read: { sheetRows: number; activeSheetRows: number; ghlRows: number };
  matched: number;
  applied: number;
  skipped: Record<string, number>;
  conflicts: number;
  error?:
    | "baseline_already_exists"
    | "read_or_validation_failed"
    | "transaction_failed";
};

function jsonAggregate(output: AggregateOutput): void {
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

function aggregateFor(
  plan: TrackerBaselinePlan,
  parsed: ReturnType<typeof parseClientTrackerValues>
): AggregateOutput {
  return {
    status: "failed",
    read: {
      sheetRows: parsed.counts.rowsRead,
      activeSheetRows: parsed.counts.activeRows,
      ghlRows: plan.counts.ghlRowsRead,
    },
    matched: plan.counts.matched,
    applied: 0,
    skipped: {
      sheetNonActive: parsed.counts.nonActiveRows,
      sheetBlankCoach: parsed.counts.blankCoachRows,
      sheetInvalidEmail: parsed.counts.invalidEmailRows,
      sheetDuplicateEmail: parsed.counts.duplicateEmailRows,
      ghlUnmatchedEmail: plan.counts.skipped.unmatchedEmail,
      ghlDuplicateEmail: plan.counts.skipped.duplicateGhlEmail,
      ghlNonCurrent: plan.counts.skipped.nonCurrentGhl,
      ghlExplicitCoach: plan.counts.skipped.explicitGhlCoach,
    },
    conflicts: plan.counts.conflicts,
  };
}

async function readAuthorizedTracker(): Promise<unknown> {
  const child = spawn(
    "gws",
    [
      "sheets",
      "spreadsheets",
      "values",
      "get",
      "--params",
      JSON.stringify({
        spreadsheetId: SPREADSHEET_ID,
        range: SHEET_RANGE,
        majorDimension: "ROWS",
        valueRenderOption: "FORMATTED_VALUE",
      }),
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    stdout += chunk;
    if (stdout.length > MAX_GWS_OUTPUT_BYTES) child.kill();
  });
  child.stderr.on("data", chunk => {
    stderr += chunk;
    if (stderr.length > 20_000) child.kill();
  });

  const exitCode: number = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => resolve(code ?? 1));
  });
  if (exitCode !== 0 || stdout.length > MAX_GWS_OUTPUT_BYTES) {
    // Never relay a Sheets response or error body, which could contain client data.
    throw new Error("Authorized tracker read did not complete.");
  }
  try {
    const payload = JSON.parse(stdout) as GwsValueResponse;
    if (!payload || typeof payload !== "object") throw new Error("invalid");
    return payload.values ?? [];
  } catch {
    throw new Error("Authorized tracker read returned an invalid response.");
  }
}

async function loadCurrentGhlClients(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>
): Promise<CurrentGhlClient[]> {
  const rows = await db
    .select({
      clientId: retentionClients.id,
      contactId: retentionClientSourceIds.externalId,
      email: retentionClients.email,
      eligibility: retentionClients.eligibility,
      coachId: retentionClients.coachId,
      sourceSnapshot: retentionClients.sourceSnapshot,
    })
    .from(retentionClients)
    .innerJoin(
      retentionClientSourceIds,
      and(
        eq(retentionClientSourceIds.clientId, retentionClients.id),
        eq(retentionClientSourceIds.source, GHL_SOURCE)
      )
    );
  return rows;
}

function sourceOwnerKey(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

async function ensureBaselineSourceOwner(
  tx: Parameters<
    Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]
  >[0],
  label: string
): Promise<string> {
  const sourceOwnerKeyValue = sourceOwnerKey(label);
  const coachId = deriveSourceCoachId(label);
  const existing = await tx
    .select()
    .from(retentionSourceOwnerMappings)
    .where(
      and(
        eq(retentionSourceOwnerMappings.source, GHL_SOURCE),
        eq(retentionSourceOwnerMappings.sourceOwnerKey, sourceOwnerKeyValue)
      )
    )
    .limit(1);
  if (existing[0]) {
    if (!existing[0].active || existing[0].coachId !== coachId) {
      throw new Error("A source-owner mapping could not be safely validated.");
    }
    return existing[0].coachId;
  }

  try {
    await tx.insert(retentionSourceOwnerMappings).values({
      id: randomUUID(),
      source: GHL_SOURCE,
      sourceOwnerKey: sourceOwnerKeyValue,
      sourceOwnerLabel: label,
      coachId,
      active: true,
    });
    return coachId;
  } catch (error) {
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
    const concurrent = await tx
      .select()
      .from(retentionSourceOwnerMappings)
      .where(
        and(
          eq(retentionSourceOwnerMappings.source, GHL_SOURCE),
          eq(retentionSourceOwnerMappings.sourceOwnerKey, sourceOwnerKeyValue)
        )
      )
      .limit(1);
    if (!concurrent[0]?.active || concurrent[0].coachId !== coachId) {
      throw new Error("A source-owner mapping could not be safely validated.");
    }
    return concurrent[0].coachId;
  }
}

function snapshotWithBaselineCoach(
  sourceSnapshot: unknown,
  importedAt: Date
): Record<string, unknown> {
  const existing =
    sourceSnapshot &&
    typeof sourceSnapshot === "object" &&
    !Array.isArray(sourceSnapshot)
      ? (sourceSnapshot as Record<string, unknown>)
      : {};
  return {
    ...existing,
    source: GHL_ROSTER_SNAPSHOT_SOURCE,
    coachOrigin: {
      origin: "client_tracker_baseline",
      labelSource: "client_tracker_baseline",
      asOf: importedAt.toISOString(),
    },
  };
}

async function assertStillEligibleBlankGhlClient(
  tx: Parameters<
    Parameters<NonNullable<Awaited<ReturnType<typeof getDb>>>["transaction"]>[0]
  >[0],
  item: TrackerBaselinePlan["items"][number]
) {
  const rows = await tx
    .select({
      id: retentionClients.id,
      eligibility: retentionClients.eligibility,
      coachId: retentionClients.coachId,
      sourceSnapshot: retentionClients.sourceSnapshot,
      contactId: retentionClientSourceIds.externalId,
    })
    .from(retentionClients)
    .innerJoin(
      retentionClientSourceIds,
      and(
        eq(retentionClientSourceIds.clientId, retentionClients.id),
        eq(retentionClientSourceIds.source, GHL_SOURCE)
      )
    )
    .where(
      and(
        eq(retentionClients.id, item.clientId),
        eq(retentionClientSourceIds.externalId, item.contactId)
      )
    )
    .limit(1);
  const client = rows[0];
  if (
    !client ||
    client.eligibility !== "active" ||
    client.coachId !== HEAD_ONLY_UNASSIGNED_COACH_ID ||
    !isCurrentGhlSnapshot(client.sourceSnapshot)
  ) {
    throw new Error(
      "A validated GHL client changed before the baseline could be applied."
    );
  }
  return client;
}

async function writeBaseline(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  setting: TrackerCoachBaselineSetting,
  plan: TrackerBaselinePlan,
  importedAt: Date
): Promise<void> {
  await db.transaction(async tx => {
    const existing = await tx
      .select({ key: retentionSettings.key })
      .from(retentionSettings)
      .where(eq(retentionSettings.key, TRACKER_COACH_BASELINE_SETTINGS_KEY))
      .limit(1);
    if (existing[0]) throw new Error("Tracker baseline already exists.");

    // First write: durable, contact-ID-only fallback map. Any later failure rolls it back.
    await tx.insert(retentionSettings).values({
      key: TRACKER_COACH_BASELINE_SETTINGS_KEY,
      value: setting,
    });

    for (const item of plan.items) {
      const current = await assertStillEligibleBlankGhlClient(tx, item);
      const coachId = await ensureBaselineSourceOwner(tx, item.coachLabel);
      await tx
        .update(retentionClients)
        .set({
          coachId,
          sourceSnapshot: snapshotWithBaselineCoach(
            current.sourceSnapshot,
            importedAt
          ),
        })
        .where(
          and(
            eq(retentionClients.id, item.clientId),
            eq(retentionClients.eligibility, "active"),
            eq(retentionClients.coachId, HEAD_ONLY_UNASSIGNED_COACH_ID)
          )
        );
      // Preserve every case fact; update only the live scope when it is still unassigned.
      await tx
        .update(retentionCases)
        .set({ coachId })
        .where(
          and(
            eq(retentionCases.clientId, item.clientId),
            eq(retentionCases.coachId, HEAD_ONLY_UNASSIGNED_COACH_ID)
          )
        );
    }

    const date = importedAt.toISOString().slice(0, 10);
    const description = `One-time coach assignment reconciliation ${date}; not recurring Sheets sync`;
    const health = await tx
      .select({ id: retentionSourceHealth.id })
      .from(retentionSourceHealth)
      .where(eq(retentionSourceHealth.source, TRACKER_SOURCE))
      .limit(1);
    if (health[0]) {
      await tx
        .update(retentionSourceHealth)
        .set({
          status: "healthy",
          description,
          lastSuccessAt: importedAt,
          lastError: null,
        })
        .where(eq(retentionSourceHealth.id, health[0].id));
    } else {
      await tx.insert(retentionSourceHealth).values({
        id: randomUUID(),
        source: TRACKER_SOURCE,
        status: "healthy",
        description,
        lastSuccessAt: importedAt,
        lastError: null,
      });
    }
  });
}

async function main(): Promise<void> {
  let parsed: ReturnType<typeof parseClientTrackerValues> | null = null;
  let plan: TrackerBaselinePlan | null = null;
  try {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable.");
    const existing = await db
      .select({ key: retentionSettings.key })
      .from(retentionSettings)
      .where(eq(retentionSettings.key, TRACKER_COACH_BASELINE_SETTINGS_KEY))
      .limit(1);
    if (existing[0]) {
      jsonAggregate({
        status: "already_applied",
        read: { sheetRows: 0, activeSheetRows: 0, ghlRows: 0 },
        matched: 0,
        applied: 0,
        skipped: {},
        conflicts: 0,
        error: "baseline_already_exists",
      });
      process.exitCode = 2;
      return;
    }

    parsed = parseClientTrackerValues(await readAuthorizedTracker());
    plan = planTrackerCoachBaseline(
      parsed.records,
      await loadCurrentGhlClients(db)
    );
    const output = aggregateFor(plan, parsed);
    const importedAt = new Date();
    const setting = makeTrackerCoachBaselineSetting(
      plan.items,
      importedAt,
      SPREADSHEET_ID
    );
    await writeBaseline(db, setting, plan, importedAt);
    output.status = "applied";
    output.applied = plan.items.length;
    jsonAggregate(output);
  } catch {
    if (parsed && plan) {
      const output = aggregateFor(plan, parsed);
      output.error = "transaction_failed";
      jsonAggregate(output);
    } else {
      jsonAggregate({
        status: "failed",
        read: { sheetRows: 0, activeSheetRows: 0, ghlRows: 0 },
        matched: 0,
        applied: 0,
        skipped: {},
        conflicts: 0,
        error: "read_or_validation_failed",
      });
    }
    process.exitCode = 1;
  }
}

void main().then(() => process.exit(process.exitCode ?? 0));
