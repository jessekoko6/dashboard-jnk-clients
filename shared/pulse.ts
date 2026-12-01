import type { AppRole } from "./retention";
import type { CategoryResult, ScoreBand } from "./clientScore";

export type PulseRow = {
  clientId: string;
  clientName: string;
  coachId: string;
  coachName: string;
  unassigned: boolean;
  score: number | null;
  band: ScoreBand;
  reason: string;
  daysSinceContact: number | null;
  lastContactAt: string | null;
  followUpDue: string | null;
  available: number;
  weightTotal: number;
};

export type PulseNote = {
  id: string;
  authorName: string;
  notedAt: string;
  note: string;
  followUpDue: string | null;
};

export type PulseDetail = PulseRow & {
  categories: CategoryResult[];
  notes: PulseNote[];
};

export type PulsePage = {
  mode: "demo" | "live";
  role: Extract<AppRole, "head_coach" | "coach">;
  rows: PulseRow[];
  coaches: { id: string; name: string }[];
  summary: { red: number; yellow: number; green: number; insufficient: number };
  notice: string;
};

export function pulseSummary(rows: PulseRow[]): PulsePage["summary"] {
  return {
    red: rows.filter(row => row.band === "RED").length,
    yellow: rows.filter(row => row.band === "YELLOW").length,
    green: rows.filter(row => row.band === "GREEN").length,
    insufficient: rows.filter(row => row.band === "INSUFFICIENT DATA").length,
  };
}

export function toPulseRow(detail: PulseDetail): PulseRow {
  return {
    clientId: detail.clientId,
    clientName: detail.clientName,
    coachId: detail.coachId,
    coachName: detail.coachName,
    unassigned: detail.unassigned,
    score: detail.score,
    band: detail.band,
    reason: detail.reason,
    daysSinceContact: detail.daysSinceContact,
    lastContactAt: detail.lastContactAt,
    followUpDue: detail.followUpDue,
    available: detail.available,
    weightTotal: detail.weightTotal,
  };
}
