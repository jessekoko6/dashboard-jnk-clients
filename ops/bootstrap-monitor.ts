import { configureVerifiedCheckinMonitor, runCheckinMonitor } from "../server/retention/monitor";
import { syncGhlReadOnly } from "../server/retention/service";

async function main() {
  // This administrative setup follows explicit user approval and verified GHL account settings.
  // It contains no credentials, raw client records, synthetic outcomes, or client-send actions.
  const roster = await syncGhlReadOnly();
  console.log(JSON.stringify({ phase: "verified_roster", ...roster }));
  if (roster.status !== "healthy") throw new Error("Complete roster coverage is required before calendar monitoring.");
  await configureVerifiedCheckinMonitor();
  const monitor = await runCheckinMonitor();
  console.log(JSON.stringify({ phase: "verified_submission_ingestion", ...monitor }));
  if (monitor.status !== "healthy") throw new Error("Complete survey ingestion must succeed before scheduling.");
}

main().then(() => process.exit(0)).catch(() => {
  console.error("Monitoring setup stopped safely. Review source-health metadata; no client message was sent.");
  process.exit(1);
});
