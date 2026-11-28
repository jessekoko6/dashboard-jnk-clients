import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "../server/db";
import { configuredTrainerizeMessageGroup } from "../server/retention/trainerizeMessageKeys";
import {
  retentionTrainerizeMessageKeys as keys,
  retentionTrainerizeMessageReceipts as receipts,
  retentionTrainerizeMessageTexts as texts,
} from "../drizzle/schema";

// Finite current-test observation only. No secrets, identity or message text is selected.
async function main() {
  const db = await getDb();
  const group = configuredTrainerizeMessageGroup();
  if (!db || !group) throw new Error("Receiver status unavailable.");
  const key = (await db.select({ id: keys.id }).from(keys).where(and(
    eq(keys.activeGroupId, group), eq(keys.groupId, group), isNull(keys.revokedAt)
  )).limit(1))[0];
  if (!key) throw new Error("No active receiver key.");
  const scope = and(eq(receipts.groupId, group), eq(receipts.keyId, key.id));
  const deadline = Date.now() + 8 * 60 * 1000;
  let previous = "";
  let lastPrint = 0;
  while (Date.now() < deadline) {
    const grouped = await db.select({ status: receipts.status, count: sql<number>`count(*)` })
      .from(receipts).where(scope).groupBy(receipts.status);
    const states = Object.fromEntries(grouped.map(row => [row.status, Number(row.count)]));
    const verified = Number((await db.select({ count: sql<number>`count(*)` }).from(receipts)
      .innerJoin(texts, eq(texts.receiptId, receipts.id))
      .where(and(scope, eq(receipts.status, "processed"))))[0]?.count ?? 0);
    const summary = JSON.stringify({ states, verifiedTextRows: verified });
    if (summary !== previous || Date.now() - lastPrint > 60_000) {
      console.log(summary);
      previous = summary;
      lastPrint = Date.now();
    }
    if (verified > 0) { console.log("Real incoming text retrieval verified; no content inspected."); return 0; }
    const pending = (states.queued ?? 0) + (states.processing ?? 0) + (states.retry ?? 0);
    if (grouped.length && pending === 0) {
      console.log("Real events authenticated but excluded or require review; no text verification claimed.");
      return 2;
    }
    await new Promise(resolve => setTimeout(resolve, 30_000));
  }
  console.log("Bounded observation ended; verification still pending. Existing native schedules are unchanged.");
  return 2;
}
main().then(code => process.exit(code)).catch(() => {
  console.error("Aggregate test observation unavailable.");
  process.exit(1);
});
