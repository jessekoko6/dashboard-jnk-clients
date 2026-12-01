import {
  EmptyState,
  ErrorState,
  InlineWarning,
  LoadingState,
  RequiredDot,
  RiskBadge,
  StatusBadge,
} from "@/components/retention-primitives";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import {
  errorText,
  formatDate,
  formatDateTime,
  dueLabel,
  isOverdue,
  renewalLabel,
  tenureLabel,
} from "@/lib/retention-format";
import {
  retentionApi,
  retentionKeys,
  RetentionApiError,
  type DraftResult,
} from "@/lib/retention-api";
import {
  CASE_STATUSES,
  INTERVENTION_OPTIONS,
  interventionKindLabel,
  type CaseDetail,
  type Intervention,
  type InterventionKind,
} from "@shared/retention";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Clipboard,
  ExternalLink,
  FileText,
  History,
  LoaderCircle,
  MessageSquareText,
  Plus,
  Save,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Link, useLocation, useParams } from "wouter";

export default function CaseDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [, setLocation] = useLocation();
  const { mode, hasLiveAccess, access, auth, authIdentity } =
    useRetentionWorkspace();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<DraftResult | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [interventionOpen, setInterventionOpen] = useState(false);

  const detail = useQuery({
    queryKey: retentionKeys.detail(mode, id, authIdentity),
    queryFn: () => retentionApi.detail({ mode, id }),
    enabled: Boolean(id) && (mode === "demo" || hasLiveAccess),
    retry: false,
  });

  useEffect(() => {
    if (
      detail.error instanceof RetentionApiError &&
      detail.error.status === 404
    )
      setLocation("/404");
  }, [detail.error, setLocation]);

  const refreshCase = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: retentionKeys.detail(mode, id, authIdentity),
      }),
      queryClient.invalidateQueries({ queryKey: ["retention", "dashboard"] }),
    ]);
  };

  const updateCase = useMutation({
    mutationFn: retentionApi.updateCase,
    onSuccess: async () => {
      toast.success("Case update recorded.");
      setEditOpen(false);
      await refreshCase();
    },
    onError: (error: unknown) =>
      toast.error(errorText(error, "The case update could not be saved.")),
  });

  const addIntervention = useMutation({
    mutationFn: retentionApi.addIntervention,
    onSuccess: async () => {
      toast.success("Intervention recorded.");
      setInterventionOpen(false);
      await refreshCase();
    },
    onError: (error: unknown) =>
      toast.error(errorText(error, "The intervention could not be recorded.")),
  });

  const generateDraft = useMutation({
    mutationFn: retentionApi.generateDraft,
    onSuccess: result => {
      setDraft(result);
      toast.success("Draft ready for coach review. It has not been sent.");
    },
    onError: (error: unknown) =>
      toast.error(
        errorText(
          error,
          "No draft could be prepared. The evidence remains available."
        )
      ),
  });

  if (mode === "live" && !auth.isAuthenticated && !auth.loading)
    return <LiveSignInPrompt />;
  if (mode === "live" && access.data?.role === "pending")
    return <AccessPending />;
  if (detail.isLoading || (mode === "live" && access.isLoading))
    return <LoadingState label="Loading case evidence" />;
  if (detail.isError)
    return (
      <ErrorState
        title="Could not load this case"
        detail={errorText(detail.error)}
        onRetry={() => void detail.refetch()}
      />
    );
  if (!detail.data) return null;

  const item = detail.data;
  const canRecord = mode === "live" && hasLiveAccess;
  const canEdit = canRecord;

  return (
    <div className="page-stack case-page">
      <div className="case-breadcrumb">
        <Link href="/queue">Action queue</Link>
        <span>/</span>
        <span>Case detail</span>
      </div>
      <section className="case-hero">
        <div className="case-hero-title">
          <p className="eyebrow">CURRENT CASE</p>
          <div className="case-name-line">
            <h2>{item.clientName}</h2>
            <RiskBadge risk={item.riskLevel} />
            <StatusBadge status={item.status} />
          </div>
          <p>{item.reason}</p>
        </div>
        <div className="case-actions">
          {canEdit ? (
            <button
              className="button button-secondary"
              onClick={() => setEditOpen(open => !open)}
            >
              <Save size={16} />
              Update case
            </button>
          ) : null}
          {canRecord ? (
            <button
              className="button button-primary"
              onClick={() => setInterventionOpen(open => !open)}
            >
              <Plus size={16} />
              Record outcome
            </button>
          ) : null}
        </div>
      </section>

      {!canRecord ? (
        <div className="preview-lock">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>
            {mode === "demo"
              ? "Sample actions are preview-only and never save."
              : "Live changes require server-approved access."}
          </span>
        </div>
      ) : null}

      {editOpen && canEdit ? (
        <CaseUpdateForm
          item={item}
          pending={updateCase.isPending}
          onSubmit={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            updateCase.mutate({
              id: item.id,
              status: String(form.get("status")) as CaseDetail["status"],
              followUpDue: toIsoDate(form.get("followUpDue")),
              barrier: String(form.get("barrier") ?? ""),
              confirmedIntent: nullableText(form.get("confirmedIntent")),
              requestedSpace: form.get("requestedSpace") === "on",
            });
          }}
        />
      ) : null}
      {interventionOpen && canRecord ? (
        <InterventionForm
          pending={addIntervention.isPending}
          onSubmit={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            addIntervention.mutate({
              caseId: item.id,
              kind: String(form.get("kind")) as InterventionKind,
              note: String(form.get("note")),
            });
          }}
        />
      ) : null}

      <section className="case-facts" aria-label="Current case details">
        <Fact label="Owner" value={item.coachName} />
        <Fact
          label="Next review"
          value={dueLabel(item.followUpDue)}
          emphasis={isOverdue(item.followUpDue)}
          description={formatDateTime(item.followUpDue)}
        />
        <Fact
          label="Pattern"
          value={item.pattern}
          description={`${item.consecutiveMisses} consecutive scheduled miss${item.consecutiveMisses === 1 ? "" : "es"}`}
        />
        <Fact
          label="Confidence"
          value={item.confidence}
          description={
            item.escalationRequired
              ? "Escalation required"
              : "No escalation required"
          }
        />
        <Fact
          label="Tenure"
          value={tenureLabel(item.startDate)}
          description={renewalLabel(item.endDate)}
        />
      </section>

      <div className="case-layout">
        <div className="case-primary-column">
          <section className="detail-section assessment-section">
            <div className="section-heading">
              <div>
                <p className="eyebrow">ASSESSMENT</p>
                <h2>What is known</h2>
              </div>
              <span
                className={
                  item.assessmentSource === "coach-confirmed"
                    ? "assessment-confirmed"
                    : "assessment-provisional"
                }
              >
                {item.assessmentSource === "coach-confirmed"
                  ? "Coach-confirmed"
                  : `Provisional · ${item.assessmentSource}`}
              </span>
            </div>
            <div className="assessment-grid">
              <div>
                <span>Likely barrier</span>
                <strong>
                  {item.barrier || "Unknown / insufficient evidence"}
                </strong>
              </div>
              <div>
                <span>Confirmed client intention</span>
                <strong>{item.confirmedIntent ?? "Not confirmed"}</strong>
              </div>
              <div>
                <span>Recommended action</span>
                <strong>{item.recommendedAction}</strong>
              </div>
              <div>
                <span>Flagged</span>
                <strong>{formatDateTime(item.flaggedAt)}</strong>
              </div>
            </div>
            <InlineWarning>
              Automated assessments are not client statements. Confirm a barrier
              or intent only after an authorized source or coach-recorded
              response.
            </InlineWarning>
          </section>

          <section className="detail-section">
            <div className="section-heading">
              <div>
                <p className="eyebrow">EVIDENCE</p>
                <h2>Dated context</h2>
              </div>
              <span>
                {item.evidence.length} item
                {item.evidence.length === 1 ? "" : "s"}
              </span>
            </div>
            {item.evidence.length ? (
              <ol className="evidence-timeline">
                {item.evidence.map(evidence => (
                  <li key={evidence.id}>
                    <div className="timeline-date">
                      {formatDate(evidence.date)}
                    </div>
                    <div className="timeline-dot" aria-hidden="true" />
                    <div className="timeline-body">
                      <div>
                        <strong>{evidence.type}</strong>
                        <span>{evidence.source}</span>
                      </div>
                      <p>{evidence.summary}</p>
                      {evidence.confirmed ? (
                        <small>Confirmed source</small>
                      ) : (
                        <small>Recorded evidence</small>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <EmptyState
                title="No dated evidence recorded"
                detail="The case remains provisional until valid source data or a coach outcome is recorded."
              />
            )}
          </section>

          <section className="detail-section">
            <div className="section-heading">
              <div>
                <p className="eyebrow">CYCLE HISTORY</p>
                <h2>Scheduled check-ins</h2>
              </div>
              <History size={19} aria-hidden="true" />
            </div>
            <div className="cycle-table-wrap">
              <table className="cycle-table">
                <thead>
                  <tr>
                    <th>Opened</th>
                    <th>Due</th>
                    <th>Cadence</th>
                    <th>Outcome</th>
                    <th>Submitted</th>
                  </tr>
                </thead>
                <tbody>
                  {item.cycles.map(cycle => (
                    <tr key={cycle.id}>
                      <td>{formatDate(cycle.openedAt)}</td>
                      <td>{formatDate(cycle.dueAt)}</td>
                      <td>{cycle.cadence}</td>
                      <td>
                        <span className={`cycle-status cycle-${cycle.status}`}>
                          {cycle.status}
                        </span>
                      </td>
                      <td>{formatDateTime(cycle.submittedAt, "—")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside className="case-side-column">
          <section className="detail-section draft-section">
            <div className="section-heading">
              <div>
                <p className="eyebrow">COACH DRAFT</p>
                <h2>Review before any use</h2>
              </div>
              <Sparkles size={18} aria-hidden="true" />
            </div>
            <p className="draft-safety">
              A draft is optional coach support. It is never sent from this
              workspace.
            </p>
            {draft ? (
              <DraftCard result={draft} />
            ) : item.suggestedMessage ? (
              <DraftCard
                result={{
                  draft: item.suggestedMessage,
                  action: item.recommendedAction,
                  source:
                    item.assessmentSource === "AI-assisted" ? "AI" : "rules",
                }}
              />
            ) : (
              <p className="muted-copy">
                No draft has been prepared. The deterministic evidence and
                recommended action remain available.
              </p>
            )}
            <button
              className="button button-secondary button-full"
              disabled={generateDraft.isPending}
              onClick={() => generateDraft.mutate({ mode, caseId: item.id })}
            >
              {generateDraft.isPending ? (
                <LoaderCircle size={16} className="animate-spin" />
              ) : (
                <FileText size={16} />
              )}
              {draft || item.suggestedMessage
                ? "Refresh coach draft"
                : "Prepare coach draft"}
            </button>
          </section>

          <section className="detail-section intervention-section">
            <div className="section-heading">
              <div>
                <p className="eyebrow">RECORDED HISTORY</p>
                <h2>Coach interventions</h2>
              </div>
              <MessageSquareText size={18} aria-hidden="true" />
            </div>
            {item.interventions.length ? (
              <ol className="intervention-list">
                {item.interventions.map(intervention => (
                  <InterventionRow
                    key={intervention.id}
                    intervention={intervention}
                  />
                ))}
              </ol>
            ) : (
              <p className="muted-copy">
                No outreach or outcome has been recorded for this case.
              </p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

function CaseUpdateForm({
  item,
  pending,
  onSubmit,
}: {
  item: CaseDetail;
  pending: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form className="record-form" onSubmit={onSubmit}>
      <div className="form-heading">
        <div>
          <p className="eyebrow">LIVE CASE UPDATE</p>
          <h2>Record a current case decision</h2>
        </div>
      </div>
      <div className="form-grid">
        <label>
          Status
          <RequiredDot />
          <select name="status" defaultValue={item.status}>
            {CASE_STATUSES.map(status => (
              <option key={status}>{status}</option>
            ))}
          </select>
        </label>
        <label>
          Follow-up due
          <input
            name="followUpDue"
            type="date"
            defaultValue={item.followUpDue?.slice(0, 10) ?? ""}
          />
        </label>
        <label>
          Confirmed barrier
          <input
            name="barrier"
            defaultValue={item.barrier}
            placeholder="Only if supported or confirmed"
          />
        </label>
        <label>
          Confirmed intention
          <input
            name="confirmedIntent"
            defaultValue={item.confirmedIntent ?? ""}
            placeholder="Only if confirmed"
          />
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            name="requestedSpace"
            defaultChecked={item.requestedSpace}
          />
          Client requested space
        </label>
      </div>
      <p className="form-note">
        The server enforces role and case access. This records a workspace
        decision; it does not send a client message.
      </p>
      <button className="button button-primary" disabled={pending}>
        {pending ? (
          <LoaderCircle size={16} className="animate-spin" />
        ) : (
          <Check size={16} />
        )}
        Save live update
      </button>
    </form>
  );
}

function InterventionForm({
  pending,
  onSubmit,
}: {
  pending: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form className="record-form" onSubmit={onSubmit}>
      <div className="form-heading">
        <div>
          <p className="eyebrow">LIVE OUTCOME</p>
          <h2>Record authorized coach context</h2>
        </div>
      </div>
      <div className="form-grid">
        <label>
          Record type
          <RequiredDot />
          <select name="kind" required>
            {INTERVENTION_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="form-wide">
          Note
          <RequiredDot />
          <textarea
            name="note"
            rows={3}
            required
            placeholder="Record only observed or confirmed context."
          />
        </label>
      </div>
      <p className="form-note">
        No new client message will be sent. Avoid assumptions about financial
        difficulty, motivation, or intent.
      </p>
      <button className="button button-primary" disabled={pending}>
        {pending ? (
          <LoaderCircle size={16} className="animate-spin" />
        ) : (
          <Plus size={16} />
        )}
        Record live outcome
      </button>
    </form>
  );
}

function DraftCard({ result }: { result: DraftResult }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.draft);
      setCopied(true);
      toast.success("Draft copied for coach review. It was not sent.");
    } catch {
      toast.error(
        "Could not copy the draft. Select the text manually instead."
      );
    }
  };
  return (
    <div className="draft-card">
      <div className="draft-meta">
        <span>
          Source:{" "}
          {result.source === "AI"
            ? "AI-assisted"
            : result.source === "template"
              ? "Approved template"
              : "Rules / template"}
        </span>
        <span>Not sent</span>
      </div>
      <p>{result.draft}</p>
      <div className="draft-action">
        <strong>Suggested action</strong>
        <span>{result.action}</span>
      </div>
      <button className="text-button" onClick={() => void copy()}>
        {copied ? <Check size={15} /> : <Clipboard size={15} />}
        {copied ? "Copied" : "Copy for coach"}
      </button>
    </div>
  );
}

function InterventionRow({ intervention }: { intervention: Intervention }) {
  return (
    <li>
      <div>
        <strong>{interventionKindLabel(intervention.kind)}</strong>
        <span>
          {formatDateTime(intervention.at)} · {intervention.author}
        </span>
      </div>
      <p>{intervention.note}</p>
      {intervention.outcome ? (
        <small>Outcome: {intervention.outcome}</small>
      ) : null}
    </li>
  );
}

function Fact({
  label,
  value,
  description,
  emphasis = false,
}: {
  label: string;
  value: string;
  description?: string;
  emphasis?: boolean;
}) {
  return (
    <div>
      <span>{label}</span>
      <strong className={emphasis ? "fact-emphasis" : ""}>{value}</strong>
      {description ? <small>{description}</small> : null}
    </div>
  );
}

function toIsoDate(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !value) return null;
  return `${value}T12:00:00.000Z`;
}

function nullableText(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !value.trim()) return null;
  return value.trim();
}

function LiveSignInPrompt() {
  return (
    <section className="restricted-panel">
      <h2>Sign in to open a live case</h2>
      <p>
        Sample case review stays available without login. Live client evidence
        requires your approved Google account.
      </p>
    </section>
  );
}

function AccessPending() {
  return (
    <section className="restricted-panel">
      <p className="eyebrow">ACCESS PENDING</p>
      <h2>This account cannot open live cases yet</h2>
      <p>
        Live case history, interventions, and outcomes remain protected until a
        Head Coach approves access.
      </p>
    </section>
  );
}
