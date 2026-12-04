/**
 * Proposed 0–100 client score. These numbers are defaults pending owner
 * approval. Change weights and bands here; the score module reads this object
 * and does not replace the rule-based lights in server/retention/rules.ts.
 *
 * Payment is not a category. Communication is a proposal and stays off unless
 * COMMUNICATION_SCORE_ENABLED=true. Zoom collection stays off unless
 * ZOOM_SYNC_ENABLED=true.
 */
export const SCORE_CATEGORY_IDS = [
  "workouts",
  "checkins",
  "habits",
  "zoom",
  "communication",
  "progress",
  "community",
] as const;

export type ScoreCategoryId = (typeof SCORE_CATEGORY_IDS)[number];

export type ClientScoreConfig = {
  weights: Record<ScoreCategoryId, number>;
  /** Connected weight below this share of the weight total stays INSUFFICIENT DATA. */
  minimumCoverageRatio: number;
  /** Rounded score. GREEN is >= greenMin, YELLOW is >= yellowMin, otherwise RED. */
  greenMin: number;
  yellowMin: number;
  checkinCycles: number;
  workoutsWindowDays: number;
  habitsWindowDays: number;
  zoomWindowDays: number;
  /** A healthy Zoom sync older than this is not verified attendance. */
  zoomFreshHours: number;
  communicationFullDays: number;
  /** Kept for older callers. A week of silence now scores 0, so this is unused. */
  communicationHalfDays: number;
  /** A healthy message-receiver run older than this is not coverage. */
  communicationSourceFreshHours: number;
  communityWindowDays: number;
};

export const CLIENT_SCORE_CONFIG: ClientScoreConfig = {
  weights: {
    workouts: 25,
    checkins: 20,
    habits: 15,
    zoom: 15,
    communication: 10,
    progress: 10,
    community: 5,
  },
  minimumCoverageRatio: 0.6,
  greenMin: 75,
  yellowMin: 50,
  checkinCycles: 3,
  workoutsWindowDays: 14,
  habitsWindowDays: 14,
  zoomWindowDays: 28,
  zoomFreshHours: 36,
  communicationFullDays: 7,
  communicationHalfDays: 14,
  communicationSourceFreshHours: 24,
  communityWindowDays: 14,
};

export function scoreWeightTotal(config: ClientScoreConfig = CLIENT_SCORE_CONFIG): number {
  return SCORE_CATEGORY_IDS.reduce((sum, id) => sum + config.weights[id], 0);
}

/** Explicit opt-in. Unset, "false", and any other value stay off. */
export function zoomSyncEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ZOOM_SYNC_ENABLED === "true";
}

/**
 * Proposed communication points. Off unless the env flag is exactly "true".
 * Turning it on scores message timing only; message text is never a score input.
 */
export function communicationScoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COMMUNICATION_SCORE_ENABLED === "true";
}
