import {
  CLIENT_SCORE_CONFIG,
  SCORE_CATEGORY_IDS,
  scoreWeightTotal,
  type ClientScoreConfig,
  type ScoreCategoryId,
} from "./scoreConfig";
import { addCalendarDays } from "./calendarDates";

/**
 * Points score that sits beside assessRetentionRisk. It never writes a case
 * and never treats a missing category as zero. Categories without a verified
 * source are excluded, then the score is rescaled over the points that remain.
 * Under the coverage minimum the status is INSUFFICIENT DATA.
 */

export type ScoreBand = "GREEN" | "YELLOW" | "RED" | "INSUFFICIENT DATA";
export type CategoryState = "scored" | "not_connected" | "insufficient" | "proposed_off";
export type CheckinCycleStatus = "completed" | "late" | "missed";
export type ForceRedReason = "serious" | "worsening" | null;

export type CategoryResult = {
  id: ScoreCategoryId;
  label: string;
  weight: number;
  state: CategoryState;
  earned: number | null;
  detail: string;
};

export type ClientScore = {
  score: number | null;
  band: ScoreBand;
  earned: number;
  available: number;
  weightTotal: number;
  coverageRatio: number;
  reason: string;
  categories: CategoryResult[];
};

export type RatioSource =
  | { connected: false }
  | { connected: true; completed: number; programmed: number };

export type ScoreInput = {
  config?: ClientScoreConfig;
  workouts: RatioSource;
  habits: RatioSource;
  /** Newest first once verified. Fewer than checkinCycles excludes the category. */
  checkins: { verified: false } | { verified: true; cycles: CheckinCycleStatus[] };
  zoom:
    | { verified: false }
    | { verified: true; attended: number; held: number };
  communication:
    | { enabled: false }
    | { enabled: true; connected: false }
    | {
        enabled: true;
        connected: true;
        /** Client start and the message receiver have both been in place for the full window. */
        observable: boolean;
        /** False when a verified client message has no usable timestamp. */
        timeKnown?: boolean;
        lastMessageAt: string | null;
        coverageStartedAt: string | null;
        now: string;
      };
  progress:
    | { connected: false }
    | { connected: true; weeklyAverage: number; goal: number };
  community: { connected: false } | { connected: true; active: boolean };
  /** Leading misses from the existing check-in rule, newest outcome first. */
  consecutiveCheckinMisses: number;
  forceRed: ForceRedReason;
};

const LABELS: Record<ScoreCategoryId, string> = {
  workouts: "Workouts",
  checkins: "Check-ins",
  habits: "Habits",
  zoom: "Zoom attendance",
  communication: "Communication (proposed)",
  progress: "Progress",
  community: "Community",
};

const NOT_CONNECTED: Record<Exclude<ScoreCategoryId, "checkins" | "zoom" | "communication">, string> = {
  workouts: "Not connected. No fresh Trainerize workout count is stored for this client.",
  habits: "Not connected. No fresh current-habit count is stored for this client.",
  progress: "Not connected. No weekly-average or goal source is wired.",
  community: "Not connected. No community activity source is wired.",
};

export type ZoomFact = { callDate: string; attended: "yes" | "no" | "unknown" };

/** Held-call facts only. Unknown, stale, or pre-start calls exclude the category. */
export function zoomFactsForScore(input: {
  fresh: boolean;
  startDate: string | null;
  today: string;
  windowDays: number;
  facts: ZoomFact[];
}): ScoreInput["zoom"] {
  if (!input.fresh || !input.startDate) return { verified: false };
  const from = addCalendarDays(input.today, -input.windowDays);
  const relevant = input.facts.filter(
    fact => fact.callDate >= from && fact.callDate <= input.today && fact.callDate >= input.startDate!
  );
  if (!relevant.length || relevant.some(fact => fact.attended === "unknown")) return { verified: false };
  return {
    verified: true,
    attended: relevant.filter(fact => fact.attended === "yes").length,
    held: relevant.length,
  };
}

export function selectRecentCheckins(
  cycles: { status: string; dueAt: string; cadence: string }[],
  clientCadence: string,
  needed: number
): { verified: true; cycles: CheckinCycleStatus[] } | { verified: false } {
  if (clientCadence !== "weekly" && clientCadence !== "biweekly" && clientCadence !== "monthly") {
    return { verified: false };
  }
  const verified = cycles
    .filter(
      cycle =>
        cycle.cadence === clientCadence &&
        (cycle.status === "completed" || cycle.status === "late" || cycle.status === "missed")
    )
    .sort((left, right) => right.dueAt.localeCompare(left.dueAt));
  if (verified.length < needed) return { verified: false };
  return {
    verified: true,
    cycles: verified.slice(0, needed).map(cycle => cycle.status as CheckinCycleStatus),
  };
}

export function scoreClient(input: ScoreInput): ClientScore {
  const config = input.config ?? CLIENT_SCORE_CONFIG;
  const categories = SCORE_CATEGORY_IDS.map(id => scoreCategory(id, input, config));
  const available = categories.reduce((sum, category) => sum + (category.state === "scored" ? category.weight : 0), 0);
  const earned = categories.reduce((sum, category) => sum + (category.state === "scored" ? category.earned ?? 0 : 0), 0);
  const weightTotal = scoreWeightTotal(config);
  const coverageRatio = weightTotal > 0 ? available / weightTotal : 0;
  const scored = finalizeScore({
    earned,
    available,
    weightTotal,
    coverageRatio,
    categories,
    config,
    input,
  });
  return { ...scored, earned, available, weightTotal, coverageRatio, categories };
}

function scoreCategory(id: ScoreCategoryId, input: ScoreInput, config: ClientScoreConfig): CategoryResult {
  const weight = config.weights[id];
  const base = { id, label: LABELS[id], weight };
  if (id === "workouts") return ratioCategory(base, input.workouts, "programmed workouts logged", config.workoutsWindowDays);
  if (id === "habits") return ratioCategory(base, input.habits, "habits completed", config.habitsWindowDays);
  if (id === "checkins") return checkinCategory(base, input.checkins, config.checkinCycles);
  if (id === "zoom") return zoomCategory(base, input.zoom);
  if (id === "communication") return communicationCategory(base, input.communication, config);
  if (id === "progress") return progressCategory(base, input.progress);
  return communityCategory(base, input.community, config.communityWindowDays);
}

function ratioCategory(
  base: Pick<CategoryResult, "id" | "label" | "weight">,
  source: RatioSource,
  noun: string,
  windowDays: number
): CategoryResult {
  if (!source.connected) {
    return { ...base, state: "not_connected", earned: null, detail: NOT_CONNECTED[base.id as "workouts" | "habits"] };
  }
  const windowText = base.id === "habits"
    ? "in the current habit assignment"
    : `in the last ${windowDays} days`;
  if (!validCount(source.completed) || !validCount(source.programmed) || source.programmed <= 0) {
    return {
      ...base,
      state: "insufficient",
      earned: null,
      detail: base.id === "habits"
        ? "No current habits with a programmed count were recorded."
        : `No programmed count was recorded for the last ${windowDays} days.`,
    };
  }
  const completed = Math.min(source.completed, source.programmed);
  return {
    ...base,
    state: "scored",
    earned: (completed / source.programmed) * base.weight,
    detail: `${completed} of ${source.programmed} ${noun} ${windowText}.`,
  };
}

function checkinCategory(
  base: Pick<CategoryResult, "id" | "label" | "weight">,
  source: ScoreInput["checkins"],
  needed: number
): CategoryResult {
  if (!source.verified || source.cycles.length < needed) {
    return {
      ...base,
      state: "insufficient",
      earned: null,
      detail: `Fewer than ${needed} verified check-ins on this client's cadence.`,
    };
  }
  const window = source.cycles.slice(0, needed);
  if (window.some(status => status !== "completed" && status !== "late" && status !== "missed")) {
    return { ...base, state: "insufficient", earned: null, detail: "A check-in outcome in the window is not verified." };
  }
  const each = base.weight / needed;
  const earned = window.reduce((sum, status) => sum + (status === "completed" ? each : status === "late" ? each / 2 : 0), 0);
  const onTime = window.filter(status => status === "completed").length;
  const late = window.filter(status => status === "late").length;
  const missed = window.filter(status => status === "missed").length;
  return {
    ...base,
    state: "scored",
    earned,
    detail: `${onTime} on time, ${late} late, ${missed} missed in the last ${needed} check-ins.`,
  };
}

function zoomCategory(base: Pick<CategoryResult, "id" | "label" | "weight">, source: ScoreInput["zoom"]): CategoryResult {
  if (!source.verified || !validCount(source.attended) || !validCount(source.held) || source.held <= 0 || source.attended > source.held) {
    return {
      ...base,
      state: "insufficient",
      earned: null,
      detail: "Not enough verified Zoom attendance. Missing or unmatched calls are not counted as misses.",
    };
  }
  return {
    ...base,
    state: "scored",
    earned: (source.attended / source.held) * base.weight,
    detail: `${source.attended} of last ${source.held} Zoom calls.`,
  };
}

/** Coverage for the 10-point category. Message text is not an input. */
export function communicationScoreInput(input: {
  sourceFresh: boolean;
  matched: boolean;
  clientStartedAt: string | null;
  webhookLiveAt: string | null;
  lastMessageAt: string | null;
  now: string;
  timeKnown?: boolean;
}): ScoreInput["communication"] {
  if (!input.sourceFresh || !input.matched) return { enabled: true, connected: false };
  const started = input.clientStartedAt ? Date.parse(input.clientStartedAt) : NaN;
  const live = input.webhookLiveAt ? Date.parse(input.webhookLiveAt) : NaN;
  const now = Date.parse(input.now);
  const opened = Number.isFinite(started) && Number.isFinite(live) ? Math.max(started, live) : NaN;
  const observable = Number.isFinite(opened)
    && Number.isFinite(now)
    && (now - opened) / 86_400_000 >= CLIENT_SCORE_CONFIG.communicationFullDays;
  return {
    enabled: true,
    connected: true,
    observable,
    timeKnown: input.timeKnown !== false,
    lastMessageAt: input.lastMessageAt,
    coverageStartedAt: Number.isFinite(opened) ? new Date(opened).toISOString() : null,
    now: input.now,
  };
}

function communicationCategory(
  base: Pick<CategoryResult, "id" | "label" | "weight">,
  source: ScoreInput["communication"],
  config: ClientScoreConfig
): CategoryResult {
  if (!source.enabled) {
    return {
      ...base,
      state: "proposed_off",
      earned: null,
      detail: "Proposed only. Off until COMMUNICATION_SCORE_ENABLED=true. Message text is not read.",
    };
  }
  if (!source.connected) {
    return {
      ...base,
      state: "insufficient",
      earned: null,
      detail: "The message receiver is not healthy or this client is not matched. Silence is not a miss.",
    };
  }
  if (source.timeKnown === false) {
    return { ...base, state: "insufficient", earned: null, detail: "The direct-message time could not be verified." };
  }
  const age = source.lastMessageAt ? ageDays(source.lastMessageAt, source.now) : null;
  if (source.lastMessageAt && (age === null || age < 0)) {
    return { ...base, state: "insufficient", earned: null, detail: "The direct-message time could not be verified." };
  }
  if (age !== null && age <= config.communicationFullDays) {
    return { ...base, state: "scored", earned: base.weight, detail: "A client message was recorded within 7 days." };
  }
  if (!source.observable) {
    return {
      ...base,
      state: "insufficient",
      earned: null,
      detail: "The client or the message receiver has not been in place for 7 days. Silence is not a miss.",
    };
  }
  const gap = clientMessageGapReason(source.lastMessageAt, source.coverageStartedAt, source.now, config.communicationFullDays);
  return {
    ...base,
    state: "scored",
    earned: 0,
    detail: gap ?? "No client message in Trainerize in the last 7 days.",
  };
}

/** Objective gap line. Dates are UTC calendar dates. No message text. */
export function clientMessageGapReason(
  lastMessageAt: string | null,
  coverageStartedAt: string | null,
  now: string,
  fullDays: number
): string | null {
  const anchor = lastMessageAt ?? coverageStartedAt;
  const age = anchor ? ageDays(anchor, now) : null;
  if (age === null || age <= fullDays) return null;
  const days = Math.floor(age);
  const last = lastMessageAt ? lastMessageAt.slice(0, 10) : "none";
  return `No client message in Trainerize for ${days} days (last: ${last})`;
}

function progressCategory(
  base: Pick<CategoryResult, "id" | "label" | "weight">,
  source: ScoreInput["progress"]
): CategoryResult {
  if (!source.connected) return { ...base, state: "not_connected", earned: null, detail: NOT_CONNECTED.progress };
  if (!Number.isFinite(source.weeklyAverage) || !Number.isFinite(source.goal) || source.goal <= 0 || source.weeklyAverage < 0) {
    return { ...base, state: "insufficient", earned: null, detail: "The weekly average or goal is not verified." };
  }
  const ratio = Math.min(1, source.weeklyAverage / source.goal);
  return {
    ...base,
    state: "scored",
    earned: ratio * base.weight,
    detail: ratio >= 1 ? "The weekly average meets the recorded goal." : "The weekly average is below the recorded goal.",
  };
}

function communityCategory(
  base: Pick<CategoryResult, "id" | "label" | "weight">,
  source: ScoreInput["community"],
  windowDays: number
): CategoryResult {
  if (!source.connected) return { ...base, state: "not_connected", earned: null, detail: NOT_CONNECTED.community };
  return {
    ...base,
    state: "scored",
    earned: source.active ? base.weight : 0,
    detail: source.active
      ? `Community activity was recorded in the last ${windowDays} days.`
      : `No community activity was recorded in the last ${windowDays} days.`,
  };
}

function finalizeScore(args: {
  earned: number;
  available: number;
  weightTotal: number;
  coverageRatio: number;
  categories: CategoryResult[];
  config: ClientScoreConfig;
  input: ScoreInput;
}): Pick<ClientScore, "score" | "band" | "reason"> {
  const coverageLow = args.weightTotal <= 0 || args.coverageRatio < args.config.minimumCoverageRatio;
  const reason = buildReason(args.input, args.categories, args.config, coverageLow && !args.input.forceRed);
  if (args.input.forceRed) {
    const score = args.available > 0 ? roundedScore(args.earned, args.available) : null;
    return { score, band: "RED", reason };
  }
  if (args.weightTotal <= 0 || args.coverageRatio < args.config.minimumCoverageRatio) {
    return { score: null, band: "INSUFFICIENT DATA", reason };
  }
  const score = roundedScore(args.earned, args.available);
  let band = bandFor(score, args.config);
  if (args.input.consecutiveCheckinMisses >= 2 && band === "GREEN") band = "YELLOW";
  if (band === "RED" && (zoomIsOnlyShortfall(args.categories) || singleMissIsOnlyShortfall(args.input, args.categories))) {
    band = "YELLOW";
  }
  return { score, band, reason };
}

function buildReason(input: ScoreInput, categories: CategoryResult[], config: ClientScoreConfig, coverageLow = false): string {
  const clauses: string[] = [];
  if (input.forceRed === "serious") clauses.push("A coach-confirmed serious concern or cancellation is recorded");
  if (input.forceRed === "worsening") clauses.push("Multiple dated coach-confirmed worsening concerns are recorded");
  if (input.consecutiveCheckinMisses >= 2) clauses.push(`missed last ${input.consecutiveCheckinMisses} check-ins`);
  else if (input.consecutiveCheckinMisses === 1) clauses.push("missed last check-in");
  else {
    const checkins = categories.find(category => category.id === "checkins");
    if (checkins?.state === "scored" && input.checkins.verified && input.checkins.cycles[0] === "late") {
      clauses.push("last check-in was late");
    } else if (checkins?.state === "scored" && input.checkins.verified) {
      const missed = input.checkins.cycles.filter(status => status === "missed").length;
      if (missed > 0) clauses.push(`${missed} of last ${input.checkins.cycles.length} check-ins missed`);
    }
  }
  const workouts = categoryClause(categories, "workouts");
  if (workouts && input.workouts.connected && input.workouts.completed < input.workouts.programmed) {
    clauses.push(`${Math.min(input.workouts.completed, input.workouts.programmed)} of ${input.workouts.programmed} programmed workouts logged`);
  }
  const habits = categoryClause(categories, "habits");
  if (habits && input.habits.connected && input.habits.completed < input.habits.programmed) {
    clauses.push(`${Math.min(input.habits.completed, input.habits.programmed)} of ${input.habits.programmed} habits completed`);
  }
  if (input.zoom.verified && input.zoom.attended < input.zoom.held && categories.find(category => category.id === "zoom")?.state === "scored") {
    clauses.push(`${input.zoom.attended} of last ${input.zoom.held} Zoom calls`);
  }
  const communication = categories.find(category => category.id === "communication");
  if (communication?.state === "scored" && communication.earned === 0 && input.communication.enabled && input.communication.connected) {
    const gap = clientMessageGapReason(
      input.communication.lastMessageAt,
      input.communication.coverageStartedAt,
      input.communication.now,
      config.communicationFullDays
    );
    if (gap) clauses.push(gap);
  }
  const progress = categories.find(category => category.id === "progress");
  if (progress?.state === "scored" && progress.earned !== null && progress.earned < progress.weight) {
    clauses.push("weekly average is below the recorded goal");
  }
  const community = categories.find(category => category.id === "community");
  if (community?.state === "scored" && community.earned === 0) clauses.push("no community activity in the last 14 days");
  if (!clauses.length) {
    return coverageLow || !categories.some(category => category.state === "scored")
      ? "Not enough connected data to score."
      : "Scored categories are within the current thresholds.";
  }
  return `${clauses.join(", ")}.`;
}

function categoryClause(categories: CategoryResult[], id: ScoreCategoryId): boolean {
  return categories.some(category => category.id === id && category.state === "scored");
}

function zoomIsOnlyShortfall(categories: CategoryResult[]): boolean {
  const zoom = categories.find(category => category.id === "zoom");
  if (!zoom || !isShort(zoom)) return false;
  return categories.every(category => category.id === "zoom" || !isShort(category));
}

function singleMissIsOnlyShortfall(input: ScoreInput, categories: CategoryResult[]): boolean {
  if (input.consecutiveCheckinMisses !== 1 || !input.checkins.verified) return false;
  const cycles = input.checkins.cycles;
  const misses = cycles.filter(status => status === "missed").length;
  if (misses !== 1 || cycles[0] !== "missed" || cycles.some(status => status === "late")) return false;
  return categories.every(category => category.id === "checkins" || !isShort(category));
}

function isShort(category: CategoryResult): boolean {
  return category.state === "scored" && category.earned !== null && category.earned + 1e-9 < category.weight;
}

function bandFor(score: number, config: ClientScoreConfig): ScoreBand {
  if (score >= config.greenMin) return "GREEN";
  if (score >= config.yellowMin) return "YELLOW";
  return "RED";
}

function roundedScore(earned: number, available: number): number {
  return Math.round((earned / available) * 100);
}

function ageDays(lastMessageAt: string, now: string): number | null {
  const last = Date.parse(lastMessageAt);
  const current = Date.parse(now);
  if (!Number.isFinite(last) || !Number.isFinite(current)) return null;
  return (current - last) / 86_400_000;
}

function validCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

export function categoryStateLabel(state: CategoryState): string {
  if (state === "scored") return "Scored";
  if (state === "not_connected") return "Not connected";
  if (state === "proposed_off") return "Proposed · off";
  return "Insufficient data";
}

const BAND_RANK: Record<ScoreBand, number> = {
  RED: 0,
  YELLOW: 1,
  GREEN: 2,
  "INSUFFICIENT DATA": 3,
};

/** Worst band first. Inside a band, lower scores come first. Missing scores are not zeros. */
export function comparePulseRows(
  left: { band: ScoreBand; score: number | null; clientName: string },
  right: { band: ScoreBand; score: number | null; clientName: string }
): number {
  const byBand = BAND_RANK[left.band] - BAND_RANK[right.band];
  if (byBand !== 0) return byBand;
  const leftScore = left.score ?? Number.POSITIVE_INFINITY;
  const rightScore = right.score ?? Number.POSITIVE_INFINITY;
  if (leftScore !== rightScore) return leftScore - rightScore;
  return left.clientName.localeCompare(right.clientName);
}

/** Same id the roster uses for a blank GHL owner. Never invent a coach name for it. */
export const UNASSIGNED_COACH_ID = "ghl_unassigned_head_only";
export const UNASSIGNED_COACH_LABEL = "Unassigned · Head Coach review";

export function pulseVisibleTo(
  viewer: { role: "head_coach" | "coach"; coachId: string | null },
  row: { coachId: string }
): boolean {
  if (viewer.role === "head_coach") return true;
  if (!viewer.coachId) return false;
  if (row.coachId === UNASSIGNED_COACH_ID) return false;
  return row.coachId === viewer.coachId;
}

export function filterPulseRows<T extends { coachId: string }>(
  rows: T[],
  viewer: { role: "head_coach" | "coach"; coachId: string | null }
): T[] {
  if (viewer.role === "head_coach") return rows;
  if (!viewer.coachId) return rows.filter(row => row.coachId !== UNASSIGNED_COACH_ID);
  return rows.filter(row => pulseVisibleTo(viewer, row));
}
