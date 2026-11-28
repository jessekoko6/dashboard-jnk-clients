import type {
  CaseDetail,
  DashboardData,
  FollowUpTask,
  RetentionCase,
  SourceHealth,
} from "@shared/retention";

const coaches = [
  { id: "demo-coach-ava", name: "Ava Reed (Fictional)", email: null },
  { id: "demo-coach-ben", name: "Ben Ortiz (Fictional)", email: null },
  { id: "demo-coach-priya", name: "Priya Shah (Fictional)", email: null },
] as const;

const now = "2026-10-29T14:00:00.000Z";
const fictional = "Fictional demonstration data only — no live client data or messages are involved.";

const cases: RetentionCase[] = [
  {
    id: "demo-case-01", clientId: "demo-client-01", clientName: "Marin Vale (Fictional)", coachId: "demo-coach-ava", coachName: coaches[0].name,
    riskLevel: "RED", status: "Escalated", reason: "A coach-confirmed cancellation intention is recorded.", recommendedAction: "Head Coach review within one business day; use only the documented concern in any coach-reviewed outreach.",
    barrier: "Human-confirmed scheduling conflict", confidence: "High", pattern: "worsening", flaggedAt: "2026-10-28T10:00:00.000Z", updatedAt: now, followUpDue: "2026-10-29T16:00:00.000Z", startDate: "2026-09-01T00:00:00.000Z", endDate: "2026-12-01T00:00:00.000Z", cadence: "weekly", consecutiveMisses: 2, escalationRequired: true, confirmedIntent: "Client stated they are considering cancellation after a documented scheduling concern.", suggestedMessage: null, assessmentSource: "coach-confirmed",
    evidence: [
      { id: "demo-e-01", date: "2026-10-22T05:00:00.000Z", type: "check-in missed", summary: "Scheduled weekly check-in was missed.", source: "Demo GHL event" },
      { id: "demo-e-02", date: "2026-10-29T05:00:00.000Z", type: "check-in missed", summary: "Second scheduled weekly check-in was missed.", source: "Demo GHL event" },
      { id: "demo-e-03", date: "2026-10-28T10:00:00.000Z", type: "cancellation intent", summary: "Coach recorded a client-stated cancellation concern.", source: "Demo coach record", confirmed: true },
    ],
  },
  {
    id: "demo-case-02", clientId: "demo-client-02", clientName: "Theo Brook (Fictional)", coachId: "demo-coach-ben", coachName: coaches[1].name,
    riskLevel: "YELLOW", status: "Outreach required", reason: "Two consecutive scheduled check-ins were missed.", recommendedAction: "Review dated history and make one supportive coach outreach within 1–3 business days if no response or requested space is recorded.",
    barrier: "Unknown", confidence: "Medium", pattern: "repeated", flaggedAt: "2026-10-29T06:00:00.000Z", updatedAt: now, followUpDue: "2026-10-31T06:00:00.000Z", startDate: "2026-08-15T00:00:00.000Z", endDate: null, cadence: "biweekly", consecutiveMisses: 2, escalationRequired: false, confirmedIntent: null, suggestedMessage: null, assessmentSource: "rules",
    evidence: [
      { id: "demo-e-04", date: "2026-10-15T05:00:00.000Z", type: "check-in missed", summary: "Scheduled biweekly check-in was missed.", source: "Demo GHL event" },
      { id: "demo-e-05", date: "2026-10-29T05:00:00.000Z", type: "check-in missed", summary: "Second scheduled biweekly check-in was missed.", source: "Demo GHL event" },
    ],
  },
  {
    id: "demo-case-03", clientId: "demo-client-03", clientName: "Lina Rowan (Fictional)", coachId: "demo-coach-priya", coachName: coaches[2].name,
    riskLevel: "YELLOW", status: "Awaiting response", reason: "Two consecutive scheduled check-ins were missed.", recommendedAction: "Review dated history; a prior supportive outreach is documented, so follow the recorded cadence only if no response is received.",
    barrier: "Unknown", confidence: "Medium", pattern: "repeated", flaggedAt: "2026-10-22T08:00:00.000Z", updatedAt: now, followUpDue: "2026-11-01T08:00:00.000Z", startDate: "2026-10-02T00:00:00.000Z", endDate: null, cadence: "weekly", consecutiveMisses: 2, escalationRequired: false, confirmedIntent: null, suggestedMessage: null, assessmentSource: "rules",
    evidence: [
      { id: "demo-e-06", date: "2026-10-15T05:00:00.000Z", type: "check-in missed", summary: "Scheduled weekly check-in was missed.", source: "Demo GHL event" },
      { id: "demo-e-07", date: "2026-10-22T05:00:00.000Z", type: "check-in missed", summary: "Second scheduled weekly check-in was missed.", source: "Demo GHL event" },
      { id: "demo-e-08", date: "2026-10-23T08:00:00.000Z", type: "coach outreach", summary: "Supportive outreach was recorded by the assigned coach.", source: "Demo coach record", confirmed: true },
    ],
  },
  {
    id: "demo-case-04", clientId: "demo-client-04", clientName: "Owen Birch (Fictional)", coachId: "demo-coach-ava", coachName: coaches[0].name,
    riskLevel: "GREEN", status: "Improving", reason: "A late completion is recorded after one missed scheduled cycle.", recommendedAction: "Continue normal coaching; the late completion updates engagement but does not erase unrelated concerns.",
    barrier: "Unknown", confidence: "Medium", pattern: "resolved", flaggedAt: "2026-10-17T05:00:00.000Z", updatedAt: now, followUpDue: null, startDate: "2026-07-11T00:00:00.000Z", endDate: null, cadence: "weekly", consecutiveMisses: 0, escalationRequired: false, confirmedIntent: null, suggestedMessage: null, assessmentSource: "rules",
    evidence: [{ id: "demo-e-09", date: "2026-10-20T18:20:00.000Z", type: "late completion", summary: "A real submission was received after the missed outcome.", source: "Demo GHL event" }],
  },
  {
    id: "demo-case-05", clientId: "demo-client-05", clientName: "Cora Finch (Fictional)", coachId: "demo-coach-ben", coachName: coaches[1].name,
    riskLevel: "GREEN", status: "Newly flagged", reason: "One scheduled check-in was missed; this alone is not a high-risk signal.", recommendedAction: "Monitor the next recorded cycle and verify any documented context before escalating.",
    barrier: "Unknown", confidence: "Low", pattern: "isolated", flaggedAt: "2026-10-28T05:00:00.000Z", updatedAt: now, followUpDue: null, startDate: "2026-10-10T00:00:00.000Z", endDate: null, cadence: "weekly", consecutiveMisses: 1, escalationRequired: false, confirmedIntent: null, suggestedMessage: null, assessmentSource: "rules",
    evidence: [{ id: "demo-e-10", date: "2026-10-28T05:00:00.000Z", type: "check-in missed", summary: "One weekly check-in was missed.", source: "Demo GHL event" }],
  },
  {
    id: "demo-case-06", clientId: "demo-client-06", clientName: "Milo Hart (Fictional)", coachId: "demo-coach-priya", coachName: coaches[2].name,
    riskLevel: "INSUFFICIENT DATA", status: "Newly flagged", reason: "No reliable scheduled outcome is recorded; schedule or source data needs verification.", recommendedAction: "Verify the active schedule and source mapping before assessing retention risk. Do not treat missing activity as a miss.",
    barrier: "Unknown", confidence: "Low", pattern: "unknown", flaggedAt: "2026-10-27T12:00:00.000Z", updatedAt: now, followUpDue: null, startDate: null, endDate: null, cadence: "unknown", consecutiveMisses: 0, escalationRequired: false, confirmedIntent: null, suggestedMessage: null, assessmentSource: "rules",
    evidence: [{ id: "demo-e-11", date: "2026-10-27T12:00:00.000Z", type: "data quality", summary: "Cadence is awaiting verified source configuration.", source: "Demo source health" }],
  },
  {
    id: "demo-case-07", clientId: "demo-client-07", clientName: "Nia Solis (Fictional)", coachId: "demo-coach-ava", coachName: coaches[0].name,
    riskLevel: "GREEN", status: "Resolved", reason: "The coach recorded a resolved concern and no later unresolved risk signal.", recommendedAction: "No further follow-up is suggested unless new documented evidence arrives.",
    barrier: "Human-confirmed travel interruption", confidence: "High", pattern: "resolved", flaggedAt: "2026-10-09T11:00:00.000Z", updatedAt: now, followUpDue: null, startDate: "2026-06-01T00:00:00.000Z", endDate: "2026-12-20T00:00:00.000Z", cadence: "biweekly", consecutiveMisses: 0, escalationRequired: false, confirmedIntent: null, suggestedMessage: null, assessmentSource: "coach-confirmed",
    evidence: [{ id: "demo-e-12", date: "2026-10-12T11:00:00.000Z", type: "resolved", summary: "Coach recorded a documented resolution.", source: "Demo coach record", confirmed: true }],
  },
  {
    id: "demo-case-08", clientId: "demo-client-08", clientName: "Ezra Quill (Fictional)", coachId: "demo-coach-ben", coachName: coaches[1].name,
    riskLevel: "GREEN", status: "Improving", reason: "A coach-documented response is recorded after an isolated check-in miss.", recommendedAction: "Continue normal coaching; no automatic follow-up will be sent.",
    barrier: "Unknown", confidence: "Medium", pattern: "resolved", flaggedAt: "2026-10-18T07:00:00.000Z", updatedAt: now, followUpDue: null, startDate: "2026-09-20T00:00:00.000Z", endDate: null, cadence: "monthly", consecutiveMisses: 0, escalationRequired: false, confirmedIntent: null, suggestedMessage: null, assessmentSource: "coach-confirmed",
    evidence: [{ id: "demo-e-13", date: "2026-10-24T09:00:00.000Z", type: "client response", summary: "Coach documented a client response; no inferred barrier is shown.", source: "Demo coach record", confirmed: true }],
  },
  {
    id: "demo-case-09", clientId: "demo-client-09", clientName: "Sage Ellis (Fictional)", coachId: "demo-coach-priya", coachName: coaches[2].name,
    riskLevel: "INSUFFICIENT DATA", status: "Newly flagged", reason: "A source conflict needs review before a check-in outcome can be assessed.", recommendedAction: "Resolve the source mapping conflict; unavailable activity is not a client risk signal.",
    barrier: "Unknown", confidence: "Low", pattern: "unknown", flaggedAt: "2026-10-29T09:00:00.000Z", updatedAt: now, followUpDue: null, startDate: "2026-10-18T00:00:00.000Z", endDate: null, cadence: "monthly", consecutiveMisses: 0, escalationRequired: false, confirmedIntent: null, suggestedMessage: null, assessmentSource: "rules",
    evidence: [{ id: "demo-e-14", date: "2026-10-29T09:00:00.000Z", type: "data quality", summary: "Monthly schedule mapping has not been verified.", source: "Demo source health" }],
  },
];

const tasks: FollowUpTask[] = [
  { id: "demo-task-01", caseId: "demo-case-01", clientName: "Marin Vale (Fictional)", coachName: coaches[0].name, dueAt: "2026-10-29T16:00:00.000Z", title: "Head Coach review documented concern", status: "due" },
  { id: "demo-task-02", caseId: "demo-case-02", clientName: "Theo Brook (Fictional)", coachName: coaches[1].name, dueAt: "2026-10-31T06:00:00.000Z", title: "Initial supportive outreach recommendation", status: "upcoming" },
  { id: "demo-task-03", caseId: "demo-case-03", clientName: "Lina Rowan (Fictional)", coachName: coaches[2].name, dueAt: "2026-11-01T08:00:00.000Z", title: "Brief follow-up recommendation", status: "upcoming" },
];

const sources: SourceHealth[] = [
  { id: "demo-ghl", name: "GHL check-in outcomes (Demo)", status: "demo", lastSuccessAt: "2026-10-29T05:05:00.000Z", description: "Fictional event history used for demonstration only." },
  { id: "demo-trainerize", name: "Trainerize activity (Demo)", status: "demo", lastSuccessAt: null, description: "Fictional pending source; missing activity is not client risk." },
  { id: "demo-tracker", name: "Client Tracker reconciliation (Demo)", status: "demo", lastSuccessAt: "2026-10-20T12:00:00.000Z", description: "Fictional one-time reconciliation state." },
];

function caseDetail(base: RetentionCase): CaseDetail {
  const cycles = base.id === "demo-case-04"
    ? [
        { id: "demo-cycle-4a", dueAt: "2026-10-17T05:00:00.000Z", openedAt: "2026-10-10T05:00:00.000Z", status: "missed" as const, submittedAt: null, cadence: "weekly" as const },
        { id: "demo-cycle-4b", dueAt: "2026-10-24T05:00:00.000Z", openedAt: "2026-10-17T05:00:00.000Z", status: "late" as const, submittedAt: "2026-10-20T18:20:00.000Z", cadence: "weekly" as const },
      ]
    : [
        { id: `${base.id}-cycle-a`, dueAt: "2026-10-15T05:00:00.000Z", openedAt: "2026-10-08T05:00:00.000Z", status: base.consecutiveMisses >= 2 ? "missed" as const : "unknown" as const, submittedAt: null, cadence: base.cadence },
        { id: `${base.id}-cycle-b`, dueAt: "2026-10-29T05:00:00.000Z", openedAt: "2026-10-22T05:00:00.000Z", status: base.consecutiveMisses >= 1 ? "missed" as const : "scheduled" as const, submittedAt: null, cadence: base.cadence },
      ];
  return {
    ...base,
    cycles,
    interventions: base.id === "demo-case-03"
      ? [{ id: "demo-int-03", at: "2026-10-23T08:00:00.000Z", kind: "supportive outreach", note: "Fictional recorded outreach for demo workflow.", author: coaches[2].name, outcome: null }]
      : [],
  };
}

export function getDemoDashboard(input?: { view?: "head" | "coach"; coachId?: string }): DashboardData {
  const selectedCases = input?.view === "coach" && input.coachId
    ? cases.filter(item => item.coachId === input.coachId)
    : cases;
  const selectedIds = new Set(selectedCases.map(item => item.id));
  const selectedTasks = tasks.filter(task => selectedIds.has(task.caseId));
  const requiresAttention = selectedCases.filter(item => item.riskLevel === "YELLOW" || item.riskLevel === "RED").length;
  return {
    mode: "demo",
    role: "pending",
    viewerName: "Demo viewer",
    monitoringStartedAt: "2026-10-01T00:00:00.000Z",
    cases: selectedCases,
    coaches: [...coaches],
    tasks: selectedTasks,
    sources,
    summary: {
      requiringAttention: requiresAttention,
      highRisk: selectedCases.filter(item => item.riskLevel === "RED").length,
      earlyWarning: selectedCases.filter(item => item.riskLevel === "YELLOW").length,
      followUpsDue: selectedTasks.filter(task => task.status === "due").length,
      improving: selectedCases.filter(item => item.status === "Improving").length,
      insufficientData: selectedCases.filter(item => item.riskLevel === "INSUFFICIENT DATA").length,
    },
    reports: [
      { label: "Fictional cases requiring attention", value: requiresAttention, denominator: selectedCases.length, unit: "cases", explanation: "Demo-only count; it does not describe a live client population." },
      { label: "Demo re-engagement after recorded intervention", value: 2, denominator: 3, unit: "clients", explanation: "Fictional illustration using documented demo outcomes only." },
      { label: "Live Trainerize activity coverage", value: null, explanation: "Unavailable in demo; no live activity source is connected." },
    ],
    notice: `${fictional} Demo actions are preview-only and never send, save, or synchronize live data.`,
  };
}

export function getDemoDetail(id: string): CaseDetail | null {
  const match = cases.find(item => item.id === id);
  return match ? caseDetail(match) : null;
}

export function getDemoDraft(id: string) {
  const item = cases.find(candidate => candidate.id === id);
  if (!item) return null;
  return {
    draft: `Preview only: Hi [Client first name], I wanted to check in based on the recorded ${item.pattern} check-in pattern. If it would be helpful, we can find a supportive next step that works for you.`,
    action: "Preview only — coach review required. No client message was sent or saved.",
    source: "fictional-demo-preview",
  };
}
