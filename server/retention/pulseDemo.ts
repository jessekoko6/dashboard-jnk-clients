import {
  comparePulseRows,
  filterPulseRows,
  scoreClient,
  UNASSIGNED_COACH_ID,
  UNASSIGNED_COACH_LABEL,
  type ScoreInput,
} from "@shared/clientScore";
import { pulseSummary, toPulseRow, type PulseDetail, type PulsePage } from "@shared/pulse";

const NOW = "2026-12-01T15:00:00.000Z";

const COACHES = {
  ava: { id: "demo-coach-ava", name: "Ava Reed (Fictional)" },
  ben: { id: "demo-coach-ben", name: "Ben Ortiz (Fictional)" },
  priya: { id: "demo-coach-priya", name: "Priya Shah (Fictional)" },
} as const;

function detail(input: {
  clientId: string;
  clientName: string;
  coachId: string;
  coachName: string;
  score: ScoreInput;
  daysSinceContact: number | null;
  lastContactAt: string | null;
  followUpDue: string | null;
  notes?: PulseDetail["notes"];
}): PulseDetail {
  const scored = scoreClient(input.score);
  return {
    clientId: input.clientId,
    clientName: input.clientName,
    coachId: input.coachId,
    coachName: input.coachName,
    unassigned: input.coachId === UNASSIGNED_COACH_ID,
    score: scored.score,
    band: scored.band,
    reason: scored.reason,
    daysSinceContact: input.daysSinceContact,
    lastContactAt: input.lastContactAt,
    followUpDue: input.followUpDue,
    available: scored.available,
    weightTotal: scored.weightTotal,
    categories: scored.categories,
    notes: input.notes ?? [],
  };
}

const base = {
  habits: { connected: false },
  communication: { enabled: false },
  progress: { connected: false },
  community: { connected: false },
  forceRed: null,
} satisfies Partial<ScoreInput>;

function demoClients(): PulseDetail[] {
  return [
    detail({
      clientId: "demo-pulse-red",
      clientName: "Rowan Ellis (Fictional)",
      coachId: COACHES.ava.id,
      coachName: COACHES.ava.name,
      daysSinceContact: 6,
      lastContactAt: "2026-11-25T15:00:00.000Z",
      followUpDue: "2026-12-03T12:00:00.000Z",
      notes: [{
        id: "demo-note-1",
        authorName: COACHES.ava.name,
        notedAt: "2026-11-25T15:00:00.000Z",
        note: "Logged a short check-in reminder. No reply is recorded.",
        followUpDue: "2026-12-03T12:00:00.000Z",
      }],
      score: {
        ...base,
        workouts: { connected: true, completed: 0, programmed: 8 },
        checkins: { verified: true, cycles: ["missed", "missed", "missed"] },
        zoom: { verified: true, attended: 0, held: 4 },
        consecutiveCheckinMisses: 3,
      },
    }),
    detail({
      clientId: "demo-pulse-cap",
      clientName: "Casey Nguyen (Fictional)",
      coachId: COACHES.ben.id,
      coachName: COACHES.ben.name,
      daysSinceContact: 2,
      lastContactAt: "2026-11-29T15:00:00.000Z",
      followUpDue: "2026-12-04T12:00:00.000Z",
      score: {
        ...base,
        workouts: { connected: true, completed: 8, programmed: 8 },
        checkins: { verified: true, cycles: ["missed", "missed", "completed"] },
        zoom: { verified: true, attended: 4, held: 4 },
        consecutiveCheckinMisses: 2,
      },
    }),
    detail({
      clientId: "demo-pulse-yellow",
      clientName: "Jules Park (Fictional)",
      coachId: COACHES.priya.id,
      coachName: COACHES.priya.name,
      daysSinceContact: null,
      lastContactAt: null,
      followUpDue: null,
      score: {
        ...base,
        workouts: { connected: true, completed: 4, programmed: 8 },
        checkins: { verified: true, cycles: ["completed", "completed", "completed"] },
        zoom: { verified: true, attended: 2, held: 4 },
        consecutiveCheckinMisses: 0,
      },
    }),
    detail({
      clientId: "demo-pulse-green",
      clientName: "Sam Ibarra (Fictional)",
      coachId: COACHES.ava.id,
      coachName: COACHES.ava.name,
      daysSinceContact: 1,
      lastContactAt: "2026-11-30T15:00:00.000Z",
      followUpDue: null,
      score: {
        ...base,
        workouts: { connected: true, completed: 6, programmed: 6 },
        checkins: { verified: true, cycles: ["completed", "completed", "completed"] },
        zoom: { verified: true, attended: 3, held: 3 },
        consecutiveCheckinMisses: 0,
      },
    }),
    detail({
      clientId: "demo-pulse-gap",
      clientName: "Noor Adel (Fictional)",
      coachId: UNASSIGNED_COACH_ID,
      coachName: UNASSIGNED_COACH_LABEL,
      daysSinceContact: null,
      lastContactAt: null,
      followUpDue: null,
      score: {
        ...base,
        workouts: { connected: false },
        checkins: { verified: true, cycles: ["completed", "late", "completed"] },
        zoom: { verified: false },
        consecutiveCheckinMisses: 0,
      },
    }),
  ];
}

export function getDemoPulse(input?: { view?: "head" | "coach"; coachId?: string }): PulsePage {
  const role = input?.view === "coach" ? "coach" : "head_coach";
  const rows = filterPulseRows(demoClients(), {
    role,
    coachId: role === "coach" ? input?.coachId ?? null : null,
  }).map(toPulseRow).sort(comparePulseRows);
  const coaches = new Map<string, string>([
    [COACHES.ava.id, COACHES.ava.name],
    [COACHES.ben.id, COACHES.ben.name],
    [COACHES.priya.id, COACHES.priya.name],
  ]);
  if (role === "head_coach") coaches.set(UNASSIGNED_COACH_ID, UNASSIGNED_COACH_LABEL);
  return {
    mode: "demo",
    role,
    rows,
    coaches: [...coaches].map(([id, name]) => ({ id, name })),
    summary: pulseSummary(rows),
    notice:
      "Fictional sample. Workout counts here are invented so a color can be previewed. Live workouts, habits, progress, and community are not connected. Communication scoring is off. No real client is shown.",
  };
}

export function getDemoPulseClient(
  clientId: string,
  input?: { view?: "head" | "coach"; coachId?: string }
): PulseDetail | null {
  const visible = new Set(getDemoPulse(input).rows.map(row => row.clientId));
  if (!visible.has(clientId)) return null;
  return demoClients().find(client => client.clientId === clientId) ?? null;
}

export const DEMO_PULSE_NOW = NOW;
