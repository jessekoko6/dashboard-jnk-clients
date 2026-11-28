import { eq } from "drizzle-orm";
import { getDb } from "../server/db";
import { retentionClients, retentionCases, retentionMemberships, retentionFollowUpTasks, retentionSourceOwnerMappings } from "../drizzle/schema";
import { isEligibleForActiveRetentionWork, isVisibleCurrentWorklistClient } from "../server/retention/service";

async function main() {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  const [clients, cases, memberships, tasks, owners] = await Promise.all([
    db.select({ id: retentionClients.id, coachId: retentionClients.coachId, eligibility: retentionClients.eligibility, sourceSnapshot: retentionClients.sourceSnapshot }).from(retentionClients),
    db.select({ id: retentionCases.id, clientId: retentionCases.clientId, coachId: retentionCases.coachId }).from(retentionCases),
    db.select({ role: retentionMemberships.role }).from(retentionMemberships),
    db.select({ caseId: retentionFollowUpTasks.caseId, state: retentionFollowUpTasks.state }).from(retentionFollowUpTasks).where(eq(retentionFollowUpTasks.state, "open")),
    db.select({ coachId: retentionSourceOwnerMappings.coachId, label: retentionSourceOwnerMappings.sourceOwnerLabel }).from(retentionSourceOwnerMappings).where(eq(retentionSourceOwnerMappings.active, true)),
  ]);
  const clientsById = new Map(clients.map(client => [client.id, client]));
  const caseById = new Map(cases.map(item => [item.id, item]));
  const labels = new Map(owners.map(owner => [owner.coachId, owner.label]));
  const snapshots = clients.map(client => ({ client, snapshot: (client.sourceSnapshot ?? {}) as Record<string, unknown> }));
  const result = {
    clients: clients.length,
    standardGhlOwnerRecords: snapshots.filter(item => item.snapshot.sourceOwnerKind === "contact_owner").length,
    resolvedStandardOwnerRecords: snapshots.filter(item => item.snapshot.sourceOwnerKind === "contact_owner" && Boolean(item.snapshot.sourceOwnerLabel)).length,
    missingStandardOwnerRecords: snapshots.filter(item => !item.snapshot.sourceOwnerId).length,
    eligibilityCounts: clients.reduce((counts, client) => { counts[client.eligibility] = (counts[client.eligibility] ?? 0) + 1; return counts; }, {} as Record<string, number>),
    sourceConfirmedAbsent: snapshots.filter(item => item.snapshot.rosterPresent === false).length,
    visibleCurrentCases: cases.filter(item => { const client = clientsById.get(item.clientId); return client && isVisibleCurrentWorklistClient(client); }).length,
    casesWithSourceOwnerLabel: cases.filter(item => labels.has(item.coachId)).length,
    caseOwnerMismatches: cases.filter(item => { const client = clientsById.get(item.clientId); return client && item.coachId !== client.coachId; }).length,
    ineligibleOpenTasks: tasks.filter(item => { const caseRow = caseById.get(item.caseId); const client = caseRow ? clientsById.get(caseRow.clientId) : undefined; return !client || !isEligibleForActiveRetentionWork(client); }).length,
    membershipsByRole: memberships.reduce((counts, membership) => { counts[membership.role] = (counts[membership.role] ?? 0) + 1; return counts; }, {} as Record<string, number>),
  };
  console.log(JSON.stringify(result));
  if (result.caseOwnerMismatches || result.ineligibleOpenTasks) process.exitCode = 1;
}

main().then(() => process.exit(process.exitCode ? Number(process.exitCode) : 0)).catch(() => { console.error("Ownership verification failed; no personal records logged."); process.exit(1); });
