import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { configuredTrainerizeMessageGroup } from "../server/retention/trainerizeMessageKeys";
import {
  isTrainerizeMessageClientCurrent,
  trainerizeMessageRosterPresenceFilter,
} from "../server/retention/trainerizeMessages";
import {
  retentionTrainerizeMessageReceipts as receipts,
  retentionTrainerizeMessageTexts as texts,
  retentionClients as clients,
  retentionClientSourceIds as sourceIds,
} from "../drizzle/schema";

// No writes, credentials, client identities or message text are selected.
async function main() {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable.");
  const fixtures: { name: string; snapshot: unknown }[] = [
    { name: "current-boolean-true", snapshot: { rosterPresent: true } },
    { name: "removed-boolean-false", snapshot: { rosterPresent: false } },
    { name: "legacy-missing-marker", snapshot: {} },
    { name: "null-snapshot", snapshot: null },
    { name: "null-marker", snapshot: { rosterPresent: null } },
    { name: "non-boolean-string-marker", snapshot: { rosterPresent: "false" } },
    { name: "non-boolean-zero-marker", snapshot: { rosterPresent: 0 } },
  ];
  for (const fixture of fixtures) {
    const snapshot = sql`cast(${JSON.stringify(fixture.snapshot)} as json)`;
    const result = await db.execute(sql`select ${trainerizeMessageRosterPresenceFilter(snapshot)} as visible`);
    const actual = Boolean(Number((result[0] as unknown as { visible: number }[])[0]?.visible));
    const expected = isTrainerizeMessageClientCurrent({ eligibility: "active", sourceSnapshot: fixture.snapshot });
    if (actual !== expected) throw new Error("Synthetic SQL roster visibility mismatch.");
    console.log(JSON.stringify({ fixture: fixture.name, visible: actual, workerAgreement: true }));
  }
  const group = configuredTrainerizeMessageGroup();
  if (!group) throw new Error("Group unavailable.");
  const rows = await db.select({ count: sql<number>`count(*)` }).from(receipts)
    .innerJoin(texts, eq(texts.receiptId, receipts.id))
    .innerJoin(clients, eq(clients.id, texts.clientId))
    .innerJoin(sourceIds, and(
      eq(sourceIds.clientId, clients.id), eq(sourceIds.source, "trainerize"),
      eq(sourceIds.externalId, receipts.senderId)
    ))
    .where(and(
      eq(receipts.groupId, group), eq(receipts.status, "processed"),
      eq(clients.eligibility, "active"), trainerizeMessageRosterPresenceFilter()
    ));
  console.log(JSON.stringify({ verifiedMessagesPassingExactInboxFilter: Number(rows[0]?.count ?? 0) }));
}
main().then(() => process.exit(0)).catch(() => {
  console.error("Inbox-filter verification failed; no sensitive data displayed.");
  process.exit(1);
});
