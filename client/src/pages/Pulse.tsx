import {
  EmptyState,
  ErrorState,
  LoadingState,
  RiskBadge,
} from "@/components/retention-primitives";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import { errorText, formatDate, formatDateTime } from "@/lib/retention-format";
import {
  retentionApi,
  retentionKeys,
  type PulseInput,
} from "@/lib/retention-api";
import { categoryStateLabel, UNASSIGNED_COACH_ID } from "@shared/clientScore";
import type { PulseDetail, PulseRow } from "@shared/pulse";
import type { RiskLevel } from "@shared/retention";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FormEvent, useMemo, useState } from "react";
import { toast } from "sonner";

const STATUSES: Array<RiskLevel | "all"> = ["all", "RED", "YELLOW", "GREEN", "INSUFFICIENT DATA"];

export default function PulsePage() {
  const { mode, auth, access, demoView, demoCoachId, isHeadCoach, authIdentity } = useRetentionWorkspace();
  const queryClient = useQueryClient();
  const [coachFilter, setCoachFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<RiskLevel | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const input = useMemo<PulseInput>(() => {
    if (mode === "live") return { mode };
    return {
      mode,
      view: demoView,
      ...(demoView === "coach" && demoCoachId ? { coachId: demoCoachId } : {}),
    };
  }, [demoCoachId, demoView, mode]);
  const identity = authIdentity;
  const pulse = useQuery({
    queryKey: retentionKeys.pulse(input, identity),
    queryFn: () => retentionApi.pulse(input),
    enabled: mode === "demo" || (access.isSuccess && access.data?.role !== "pending"),
    retry: false,
  });
  const detailInput = { ...input, clientId: selectedId ?? "" };
  const detail = useQuery({
    queryKey: retentionKeys.pulseClient(input.mode, detailInput.clientId, input.view, input.coachId, identity),
    queryFn: () => retentionApi.pulseClient(detailInput),
    enabled: Boolean(selectedId) && (mode === "demo" || (access.isSuccess && access.data?.role !== "pending")),
    retry: false,
  });

  if (mode === "live" && auth.loading) return <LoadingState label="Checking live access" />;
  if (mode === "live" && !auth.isAuthenticated && !auth.loading) return <LiveSignInPrompt />;
  if (mode === "live" && access.data?.role === "pending") return <AccessPending />;
  if (mode === "live" && access.isLoading) return <LoadingState label="Checking live access" />;
  if (mode === "live" && access.isError) {
    return <ErrorState title="Could not check access" detail={errorText(access.error)} onRetry={() => void access.refetch()} />;
  }
  if (pulse.isLoading || !pulse.data) {
    if (pulse.isError) {
      return <ErrorState title="Could not load the pulse" detail={errorText(pulse.error)} onRetry={() => void pulse.refetch()} />;
    }
    return <LoadingState label="Loading the pulse" />;
  }

  const head = pulse.data.role === "head_coach";
  const rows = pulse.data.rows.filter(row => {
    if (head && coachFilter === UNASSIGNED_COACH_ID && !row.unassigned) return false;
    if (head && coachFilter !== "all" && coachFilter !== UNASSIGNED_COACH_ID && row.coachId !== coachFilter) return false;
    if (statusFilter !== "all" && row.band !== statusFilter) return false;
    return true;
  });
  const selected = rows.find(row => row.clientId === selectedId) ?? null;

  return (
    <div className="page-stack pulse-page">
      <section className="page-intro-split">
        <div>
          <p className="eyebrow">PULSE</p>
          <h2>Who needs a look today.</h2>
          <p className="page-lede">{pulse.data.notice}</p>
        </div>
      </section>
      <section className="pulse-summary" aria-label="Score counts">
        <Count label="Red" value={pulse.data.summary.red} tone="red" />
        <Count label="Yellow" value={pulse.data.summary.yellow} tone="yellow" />
        <Count label="Green" value={pulse.data.summary.green} tone="green" />
      </section>
      <p className="pulse-coverage-note">{pulse.data.summary.insufficient} with insufficient data</p>
      <div className="pulse-filters">
        {head ? (
          <label>
            Coach
            <select value={coachFilter} onChange={event => setCoachFilter(event.target.value)}>
              <option value="all">All coaches</option>
              <option value={UNASSIGNED_COACH_ID}>Unassigned</option>
              {pulse.data.coaches.filter(coach => coach.id !== UNASSIGNED_COACH_ID).map(coach => (
                <option key={coach.id} value={coach.id}>{coach.name}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          Status
          <select value={statusFilter} onChange={event => setStatusFilter(event.target.value as RiskLevel | "all")}>
            {STATUSES.map(status => <option key={status} value={status}>{status === "all" ? "All statuses" : status}</option>)}
          </select>
        </label>
        {head ? (
          <button
            type="button"
            className="button button-secondary"
            onClick={() => {
              setCoachFilter("all");
              setStatusFilter("RED");
            }}
          >
            All reds
          </button>
        ) : null}
      </div>
      <div className="pulse-layout">
        <div className="pulse-list">
          {rows.length ? rows.map(row => (
            <button
              key={row.clientId}
              type="button"
              className={row.clientId === selectedId ? "pulse-row pulse-row-open" : "pulse-row"}
              data-band={row.band}
              onClick={() => {
                setSelectedId(row.clientId);
                document.getElementById("pulse-panel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
              }}
            >
              <span className="pulse-score">{row.score ?? "—"}</span>
              <span className="pulse-copy">
                <span className="pulse-name-line">
                  <strong>{row.clientName}</strong>
                  <RiskBadge risk={row.band} />
                </span>
                <span>{row.coachName}</span>
                <span>{row.reason}</span>
                <span className="pulse-meta">
                  {contactLabel(row)}
                  {row.followUpDue ? ` · Follow-up ${formatDate(row.followUpDue)}` : ""}
                  {` · ${row.available}/${row.weightTotal} connected`}
                </span>
              </span>
            </button>
          )) : <EmptyState title="No clients in this view" detail="Try another coach or status. Unassigned owners stay in their own bucket." />}
        </div>
        <PulsePanel
          row={selected}
          detail={detail.data}
          loading={Boolean(selectedId) && detail.isLoading}
          error={detail.isError ? errorText(detail.error) : null}
          canSave={mode === "live" && (isHeadCoach || access.data?.role === "coach")}
          onSave={async (note, followUpDue) => {
            if (!selectedId) return false;
            try {
              await retentionApi.addPulseNote({ clientId: selectedId, note, followUpDue });
              await queryClient.invalidateQueries({ queryKey: retentionKeys.pulse(input, identity) });
              await queryClient.invalidateQueries({
                queryKey: retentionKeys.pulseClient(input.mode, selectedId, input.view, input.coachId, identity),
              });
              toast.success("Outreach note saved.");
              return true;
            } catch (error) {
              toast.error(errorText(error, "The note could not be saved."));
              return false;
            }
          }}
        />
      </div>
    </div>
  );
}

function Count({ label, value, tone }: { label: string; value: number; tone: "red" | "yellow" | "green" }) {
  return (
    <div className={`pulse-count pulse-count-${tone}`}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function contactLabel(row: PulseRow): string {
  if (row.daysSinceContact === null) return "No contact logged";
  if (row.daysSinceContact === 0) return "Last contact today";
  if (row.daysSinceContact === 1) return "Last contact 1 day ago";
  return `Last contact ${row.daysSinceContact} days ago`;
}

function PulsePanel({
  row,
  detail,
  loading,
  error,
  canSave,
  onSave,
}: {
  row: PulseRow | null;
  detail: PulseDetail | undefined;
  loading: boolean;
  error: string | null;
  canSave: boolean;
  onSave: (note: string, followUpDue: string | null) => Promise<boolean>;
}) {
  const [pending, setPending] = useState(false);
  if (!row) {
    return <aside id="pulse-panel" className="pulse-panel"><p>Select a client to see the score breakdown.</p></aside>;
  }
  return (
    <aside id="pulse-panel" className="pulse-panel">
      <p className="eyebrow">SCORE BREAKDOWN</p>
      <h2>{row.clientName}</h2>
      <p>{row.coachName}</p>
      <p className="pulse-panel-reason">{row.reason}</p>
      <p className="pulse-panel-coverage">{row.available} of {row.weightTotal} points connected</p>
      {loading ? <LoadingState label="Loading the breakdown" /> : null}
      {error ? <p>{error}</p> : null}
      {detail ? (
        <ul className="pulse-factors">
          {detail.categories.map(category => (
            <li key={category.id}>
              <div>
                <strong>{category.label}</strong>
                <span>{categoryStateLabel(category.state)}</span>
              </div>
              <b>{category.earned === null ? "—" : `${trimNumber(category.earned)} / ${category.weight}`}</b>
              <p>{category.detail}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="pulse-note-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!canSave || pending) return;
          const form = event.currentTarget;
          const note = String(new FormData(form).get("note") ?? "");
          const followUpDue = String(new FormData(form).get("followUpDue") ?? "") || null;
          setPending(true);
          void onSave(note, followUpDue).then(saved => {
            if (saved) form.reset();
          }).finally(() => setPending(false));
        }}
      >
        <h3>Outreach note</h3>
        <p>Saved as you, at the time you submit it. This does not message the client.</p>
        <textarea name="note" maxLength={500} required disabled={!canSave || pending} placeholder="What did you do?" />
        <label>
          Follow-up date
          <input name="followUpDue" type="date" disabled={!canSave || pending} />
        </label>
        <button className="button button-primary" type="submit" disabled={!canSave || pending}>
          {canSave ? "Save note" : "Sample mode does not save notes"}
        </button>
      </form>
      {detail?.notes.length ? (
        <ul className="pulse-notes">
          {detail.notes.map(note => (
            <li key={note.id}>
              <strong>{note.authorName}</strong>
              <span>{formatDateTime(note.notedAt)}</span>
              <p>{note.note}</p>
              {note.followUpDue ? <small>Follow-up {formatDate(note.followUpDue)}</small> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </aside>
  );
}

function trimNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function LiveSignInPrompt() {
  return (
    <section className="restricted-panel">
      <h2>Sign in to see your clients</h2>
      <p>Sample data stays available without login. Live records require your approved Google account.</p>
    </section>
  );
}

function AccessPending() {
  return (
    <section className="restricted-panel">
      <p className="eyebrow">ACCESS PENDING</p>
      <h2>This account is not approved for client data</h2>
      <p>A Head Coach must assign access before live clients can be viewed.</p>
    </section>
  );
}
