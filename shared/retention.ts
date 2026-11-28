export type RiskLevel = "GREEN" | "YELLOW" | "RED" | "INSUFFICIENT DATA";
export type CaseStatus = "Newly flagged" | "Outreach required" | "Awaiting response" | "Follow-up required" | "Improving" | "Resolved" | "Escalated";
export type DataMode = "demo" | "live";
export type Cadence = "weekly" | "biweekly" | "monthly" | "unknown";
export type AppRole = "head_coach" | "coach" | "pending";

/** Stable API values; the UI renders the paired human labels rather than submitting labels. */
export const INTERVENTION_KINDS = [
 "outreach",
 "response",
 "no_response",
 "confirmed_barrier",
 "requested_space",
 "false_positive",
 "resolved",
 "renewed",
 "cancelled",
 "reengaged",
 "escalation",
 "serious_complaint",
 "cancellation_intent",
 "worsening_unresolved_concern",
] as const;
export type InterventionKind = (typeof INTERVENTION_KINDS)[number];
export const INTERVENTION_OPTIONS: ReadonlyArray<{
 value: InterventionKind;
 label: string;
}> = [
 { value: "outreach", label: "Recorded outreach" },
 { value: "response", label: "Client responded" },
 { value: "no_response", label: "No response recorded" },
 { value: "confirmed_barrier", label: "Confirmed barrier" },
 { value: "requested_space", label: "Client requested space" },
 { value: "false_positive", label: "Human-confirmed false positive" },
 { value: "resolved", label: "Resolution recorded" },
 { value: "renewed", label: "Renewal recorded" },
 { value: "cancelled", label: "Cancellation recorded" },
 { value: "reengaged", label: "Re-engagement confirmed" },
 { value: "escalation", label: "Escalation recorded" },
 { value: "serious_complaint", label: "Serious complaint confirmed by coach" },
 { value: "cancellation_intent", label: "Cancellation intention confirmed by coach" },
 { value: "worsening_unresolved_concern", label: "Worsening unresolved concern confirmed by coach" },
];
export function interventionKindLabel(kind: string): string {
 return INTERVENTION_OPTIONS.find(option => option.value === kind)?.label ?? kind;
}
export interface EvidenceItem { id: string; date: string; type: string; summary: string; source: string; confirmed?: boolean; }
export interface CheckInCycle { id: string; dueAt: string; openedAt: string; status: "scheduled" | "completed" | "missed" | "late" | "unknown"; submittedAt?: string | null; cadence: Cadence; }
export interface Intervention { id: string; at: string; kind: string; note: string; author: string; outcome?: string | null; }
export interface RetentionCase {
 id: string; clientId: string; clientName: string; coachId: string; coachName: string;
 riskLevel: RiskLevel; status: CaseStatus; reason: string; recommendedAction: string;
 barrier: string; confidence: "High" | "Medium" | "Low"; pattern: "isolated" | "repeated" | "worsening" | "resolved" | "unknown";
 flaggedAt: string; updatedAt: string; followUpDue: string | null; startDate: string | null; endDate: string | null;
 cadence: Cadence; consecutiveMisses: number; escalationRequired: boolean; confirmedIntent: string | null;
 suggestedMessage: string | null; assessmentSource: "rules" | "AI-assisted" | "coach-confirmed"; evidence: EvidenceItem[];
 requestedSpace?: boolean; profileUrl?: string | null;
}
export interface CaseDetail extends RetentionCase { cycles: CheckInCycle[]; interventions: Intervention[]; }
export interface CoachOption { id: string; name: string; email?: string | null; }
export interface SourceHealth { id: string; name: string; status: "demo" | "awaiting_setup" | "configured" | "healthy" | "stale" | "error"; lastSuccessAt: string | null; description: string; error?: string | null; }
export interface FollowUpTask { id: string; caseId: string; clientName: string; coachName: string; dueAt: string; title: string; status: "due" | "upcoming" | "done"; }
export interface ReportMetric { label: string; value: number | null; denominator?: number | null; unit?: string; explanation: string; }
export type FeedbackLens = 'concern' | 'working';
export type FeedbackTrend = 'up' | 'down' | 'flat' | 'insufficient';
/** Exact approved written evidence available only in authorized live Head Coach insight cards. */
export interface CheckinInsightApprovedResponse { promptSource:string; responseText:string; }
export interface CheckinInsightClient {
 clientName:string;
 ownerName:string;
 submittedAt:string;
 promptSource:string;
 responses:CheckinInsightApprovedResponse[];
}
export interface CheckinInsightCoachCount { ownerName:string; count:number; }
export interface CheckinInsightTheme {
 key:string;
 label:string;
 lens:FeedbackLens;
 count:number;
 share:number;
 recentCount:number;
 previousCount:number;
 trend:FeedbackTrend;
 promptSources:string[];
 excerpt:string|null;
 confidence:'High'|'Medium'|'Low';
 ideas:string[];
 clients:CheckinInsightClient[];
 coachCounts:CheckinInsightCoachCount[];
}
export interface CheckinInsightsData {
 sourceStatus: SourceHealth;
 window:{startAt:string;endAt:string};
 analyzedSubmissions:number;
 classifiedSubmissions:number;
 pendingSubmissions:number;
 concerns:CheckinInsightTheme[];
 working:CheckinInsightTheme[];
 contextNote:string;
}
export interface DashboardData {
 mode: DataMode; role: AppRole; viewerName: string; monitoringStartedAt: string | null;
 cases: RetentionCase[]; coaches: CoachOption[]; tasks: FollowUpTask[]; sources: SourceHealth[];
 summary: { requiringAttention: number; highRisk: number; earlyWarning: number; followUpsDue: number; improving: number; insufficientData: number; };
 reports: ReportMetric[]; notice: string;
}
export interface AccessInfo { role: AppRole; name: string; email: string | null; coachId: string | null; }
export const CASE_STATUSES: CaseStatus[] = ["Newly flagged", "Outreach required", "Awaiting response", "Follow-up required", "Improving", "Resolved", "Escalated"];
export const RISK_LEVELS: RiskLevel[] = ["RED", "YELLOW", "GREEN", "INSUFFICIENT DATA"];
export const APPROVED_SURVEYS = {
 sbZ92lskISzzgIpTNBAs: "biweekly",
 "6ZP86gKH2fzZ1K1ijBHM": "weekly",
 LCAGRctakc2OvaUUhXm1: "weekly",
} as const;
