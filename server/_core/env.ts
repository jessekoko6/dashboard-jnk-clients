// Values are read at use time so tests can stub process.env.
export const ENV = {
  get appId() {
    return "jnkcare";
  },
  get cookieSecret() {
    return process.env.SESSION_SECRET ?? "";
  },
  get databaseUrl() {
    return process.env.DATABASE_URL ?? "";
  },
  get ownerOpenId() {
    return "";
  },
  get headCoachEmails() {
    return process.env.JNK_HEAD_COACH_EMAILS ?? "jessekoko6@gmail.com";
  },
  get webhookSecret() {
    return process.env.JNK_WEBHOOK_SECRET ?? "";
  },
  get trainerizeApiToken() {
    return process.env.TRAINERIZE_API_TOKEN ?? "";
  },
  get trainerizeGroupId() {
    return process.env.TRAINERIZE_GROUP_ID ?? "";
  },
  get isProduction() {
    return process.env.NODE_ENV === "production";
  },
  get csmExportEnabled() {
    return process.env.JNK_CSM_EXPORT_ENABLED === "true";
  },
  get csmExportReadKey() {
    return process.env.JNK_CSM_EXPORT_READ_KEY ?? "";
  },
  get googleClientId() {
    return process.env.GOOGLE_CLIENT_ID ?? "";
  },
  get googleClientSecret() {
    return process.env.GOOGLE_CLIENT_SECRET ?? "";
  },
  get teamPasscode() {
    return process.env.DASHBOARD_TEAM_PASSCODE ?? "";
  },
  get openaiApiKey() {
    return process.env.OPENAI_API_KEY ?? "";
  },
  get openaiBaseUrl() {
    return (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  },
  get openaiModel() {
    return process.env.OPENAI_MODEL ?? "";
  },
  get cronSecret() {
    return process.env.CRON_SECRET ?? "";
  },
  get zoomAccountId() {
    return process.env.ZOOM_ACCOUNT_ID ?? "";
  },
  get zoomClientId() {
    return process.env.ZOOM_CLIENT_ID ?? "";
  },
  get zoomClientSecret() {
    return process.env.ZOOM_CLIENT_SECRET ?? "";
  },
  get zoomSyncEnabled() {
    return process.env.ZOOM_SYNC_ENABLED === "true";
  },
  get communicationScoreEnabled() {
    return process.env.COMMUNICATION_SCORE_ENABLED === "true";
  },
};
