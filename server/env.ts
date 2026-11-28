import "dotenv/config";

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function enabled(name: string): boolean {
  const value = optional(name)?.toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function databaseUrl(): string {
  const direct = optional("DATABASE_URL") || optional("MYSQL_URL");
  if (direct) return direct;
  const host = optional("MYSQLHOST") || optional("MYSQL_HOST");
  const user = optional("MYSQLUSER") || optional("MYSQL_USER");
  const password = process.env.MYSQLPASSWORD ?? process.env.MYSQL_PASSWORD ?? "";
  const database = optional("MYSQLDATABASE") || optional("MYSQL_DATABASE");
  const port = optional("MYSQLPORT") || optional("MYSQL_PORT") || "3306";
  if (host && user && database) {
    const userPart = encodeURIComponent(user);
    const passwordPart = encodeURIComponent(password);
    return `mysql://${userPart}:${passwordPart}@${host}:${port}/${database}`;
  }
  throw new Error(
    "Set DATABASE_URL, or the MySQL plugin variables MYSQLHOST, MYSQLUSER, MYSQLPASSWORD, and MYSQLDATABASE.",
  );
}

const production = process.env.NODE_ENV === "production";
const sessionSecret = optional("SESSION_SECRET") || (production ? "" : "dev-only-session-secret");

if (production && sessionSecret.length < 16) {
  throw new Error("SESSION_SECRET is required in production and must be at least 16 characters.");
}

const port = Number(process.env.PORT || 4317);

export const env = {
  production,
  port,
  databaseUrl: databaseUrl(),
  sessionSecret,
  appUrl: (optional("APP_URL") || `http://127.0.0.1:${port}`).replace(/\/$/, ""),
  googleClientId: optional("GOOGLE_CLIENT_ID"),
  googleClientSecret: optional("GOOGLE_CLIENT_SECRET"),
  authDevLogin: enabled("AUTH_DEV_LOGIN") && !production,
  headCoachEmails: optional("JNK_HEAD_COACH_EMAILS"),
  cronSecret: optional("CRON_SECRET"),
  webhookSecret: optional("JNK_WEBHOOK_SECRET"),
  trainerizeWebhookSecret: optional("TRAINERIZE_WEBHOOK_SECRET"),
  ghlToken: optional("GHL_API_TOKEN"),
  ghlLocationId: optional("GHL_LOCATION_ID"),
  ghlClientTag: optional("GHL_CLIENT_TAG"),
  trainerizeToken: optional("TRAINERIZE_API_TOKEN"),
  trainerizeGroupId: optional("TRAINERIZE_GROUP_ID"),
  openaiKey: optional("OPENAI_API_KEY"),
  openaiBaseUrl: (optional("OPENAI_BASE_URL") || "https://api.openai.com/v1").replace(/\/$/, ""),
  openaiModel: optional("OPENAI_MODEL") || "gpt-4o-mini",
  csmExportEnabled: enabled("JNK_CSM_EXPORT_ENABLED"),
  csmExportKey: optional("JNK_CSM_EXPORT_READ_KEY"),
  schedulerEnabled: (optional("SCHEDULER_ENABLED") ?? "true").toLowerCase() !== "false",
  accountTimeZone: optional("ACCOUNT_TIME_ZONE") || "America/Chicago",
};

export const googleConfigured = Boolean(env.googleClientId && env.googleClientSecret);
