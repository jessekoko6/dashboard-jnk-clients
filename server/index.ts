import { createApp } from "./app";
import { runMigrations } from "./db";
import { env } from "./env";
import { seedHeadCoaches, JOB_NAMES, jobInterval, runJob, type JobName } from "./jobs";

const timers: NodeJS.Timeout[] = [];

function startScheduler() {
  JOB_NAMES.forEach((name, index) => {
    const delay = (index + 1) * 20_000;
    const starter = setTimeout(() => {
      void runJob(name);
      const interval = setInterval(() => {
        void runJob(name);
      }, jobInterval(name as JobName));
      timers.push(interval);
    }, delay);
    timers.push(starter);
  });
}

async function main() {
  await runMigrations();
  await seedHeadCoaches();
  const app = await createApp();
  app.listen(env.port, "0.0.0.0", () => {
    console.log(`jnkcare listening on ${env.port}`);
  });
  if (env.schedulerEnabled) startScheduler();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
