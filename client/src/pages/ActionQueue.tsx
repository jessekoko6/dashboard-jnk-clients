import {
  EmptyState,
  ErrorState,
  LoadingState,
  RiskBadge,
  StatusBadge,
} from "@/components/retention-primitives";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import {
  dueLabel,
  errorText,
  isOverdue,
  renewalLabel,
  tenureLabel,
} from "@/lib/retention-format";
import type { RetentionCase, RiskLevel } from "@shared/retention";
import {
  ArrowDownUp,
  CalendarClock,
  ChevronRight,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { useMemo } from "react";
import { Link, useLocation, useSearch } from "wouter";

const riskOptions: Array<RiskLevel | "all"> = [
  "all",
  "RED",
  "YELLOW",
  "GREEN",
  "INSUFFICIENT DATA",
];

function getDateValue(value: string | null) {
  if (!value) return Number.MAX_SAFE_INTEGER;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time;
}

export default function ActionQueuePage() {
  const { dashboard, mode, access, auth, demoView } = useRetentionWorkspace();
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const parameters = useMemo(() => new URLSearchParams(search), [search]);

  const query = parameters.get("q") ?? "";
  const risk = parameters.get("risk") ?? "all";
  const status = parameters.get("status") ?? "active";
  const coach = parameters.get("coach") ?? "all";
  const tenure = parameters.get("tenure") ?? "all";
  const renewal = parameters.get("renewal") ?? "all";
  const order = parameters.get("sort") ?? "due";

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(search);
    if (
      !value ||
      value === "all" ||
      (key === "status" && value === "active") ||
      (key === "sort" && value === "due")
    )
      next.delete(key);
    else next.set(key, value);
    setLocation(
      next.size
        ? `${location.split("?")[0]}?${next.toString()}`
        : location.split("?")[0]
    );
  };

  if (mode === "live" && auth.loading)
    return <LoadingState label="Checking live access" />;
  if (mode === "live" && !access.isLoading && !access.data && !access.error) {
    return <LiveSignInPrompt />;
  }
  if (mode === "live" && access.data?.role === "pending")
    return <AccessPending />;
  if (dashboard.isLoading)
    return <LoadingState label="Loading the action queue" />;
  if (dashboard.isError)
    return (
      <ErrorState
        detail={errorText(dashboard.error)}
        onRetry={() => void dashboard.refetch()}
      />
    );
  if (!dashboard.data) return null;

  const data = dashboard.data;
  const canFilterByCoach =
    mode === "demo" ? demoView === "head" : access.data?.role === "head_coach";
  const cases = data.cases
    .filter(
      item =>
        status === "all" ||
        (status === "active"
          ? item.status !== "Resolved"
          : item.status === status)
    )
    .filter(item => risk === "all" || item.riskLevel === risk)
    .filter(
      item => !canFilterByCoach || coach === "all" || item.coachId === coach
    )
    .filter(item => {
      if (tenure === "all") return true;
      const start = item.startDate ? new Date(item.startDate).getTime() : NaN;
      const ageDays = Number.isNaN(start)
        ? Infinity
        : (Date.now() - start) / 86_400_000;
      if (tenure === "first30") return ageDays <= 30;
      if (tenure === "first90") return ageDays <= 90;
      return ageDays > 90;
    })
    .filter(item => {
      if (renewal === "all") return true;
      const end = item.endDate ? new Date(item.endDate).getTime() : NaN;
      const days = Number.isNaN(end)
        ? Infinity
        : (end - Date.now()) / 86_400_000;
      return renewal === "soon" ? days >= 0 && days <= 30 : days > 30;
    })
    .filter(item => {
      const searchable =
        `${item.clientName} ${item.coachName} ${item.reason} ${item.status}`.toLowerCase();
      return searchable.includes(query.trim().toLowerCase());
    })
    .sort((left, right) => sortCases(left, right, order));

  return (
    <div className="page-stack">
      <section className="queue-intro">
        <div>
          <p className="eyebrow">TODAY’S REVIEW</p>
          <h2>Notice the evidence. Choose the next supportive step.</h2>
          <p className="page-lede">
            Cases are current flags, not a complete roster. A risk label never
            replaces coach review.
          </p>
          {mode === "live" ? (
            <details className="mt-3 max-w-2xl text-sm">
              <summary className="cursor-pointer font-medium">How clients enter or leave this queue</summary>
              <p className="mt-2">
                GHL current-client membership and contact Owner refresh every two hours.
                New clients enter tracking on the next successful refresh; their case
                appears when assessed or when source setup needs review.
              </p>
              <p className="mt-2">
                An effective CRM deactivation date or removal from the complete
                current-client roster removes a client from the current worklist
                and stops open staff follow-ups. History is kept. A contract end
                date alone does not cancel a client, and a failed sync never
                removes clients. Unclear current records remain setup review.
              </p>
            </details>
          ) : null}
        </div>
        <dl className="queue-strip" aria-label="Queue totals">
          <div>
            <dt>Attention</dt>
            <dd>{data.summary.requiringAttention}</dd>
          </div>
          <div>
            <dt>Due now</dt>
            <dd>{data.summary.followUpsDue}</dd>
          </div>
          <div>
            <dt>High risk</dt>
            <dd>{data.summary.highRisk}</dd>
          </div>
          <div>
            <dt>Insufficient evidence</dt>
            <dd>{data.summary.insufficientData}</dd>
          </div>
        </dl>
      </section>

      <section className="filter-block" aria-label="Filter action queue">
        <div className="filter-label">
          <SlidersHorizontal size={16} aria-hidden="true" />
          Filter & sort
        </div>
        <label className="search-control">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Search cases</span>
          <input
            value={query}
            onChange={event => setFilter("q", event.target.value)}
            placeholder="Search current cases"
          />
        </label>
        <label className="filter-select">
          <span>Risk</span>
          <select
            value={risk}
            onChange={event => setFilter("risk", event.target.value)}
          >
            {riskOptions.map(option => (
              <option key={option} value={option}>
                {option === "all" ? "Any risk" : option}
              </option>
            ))}
          </select>
        </label>
        <label className="filter-select">
          <span>Status</span>
          <select
            value={status}
            onChange={event => setFilter("status", event.target.value)}
          >
            <option value="active">Actionable</option>
            <option value="all">Any status</option>
            {[
              "Newly flagged",
              "Outreach required",
              "Awaiting response",
              "Follow-up required",
              "Improving",
              "Resolved",
              "Escalated",
            ].map(option => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
        {canFilterByCoach ? (
          <label className="filter-select">
            <span>Coach</span>
            <select
              value={coach}
              onChange={event => setFilter("coach", event.target.value)}
            >
              <option value="all">All coaches</option>
              {data.coaches.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="filter-select">
          <span>Tenure</span>
          <select
            value={tenure}
            onChange={event => setFilter("tenure", event.target.value)}
          >
            <option value="all">Any tenure</option>
            <option value="first30">First 30 days</option>
            <option value="first90">First 90 days</option>
            <option value="established">Over 90 days</option>
          </select>
        </label>
        <label className="filter-select">
          <span>Renewal</span>
          <select
            value={renewal}
            onChange={event => setFilter("renewal", event.target.value)}
          >
            <option value="all">Any proximity</option>
            <option value="soon">Next 30 days</option>
            <option value="later">Over 30 days</option>
          </select>
        </label>
        <label className="filter-select sort-select">
          <ArrowDownUp size={14} aria-hidden="true" />
          <span>Sort</span>
          <select
            value={order}
            onChange={event => setFilter("sort", event.target.value)}
          >
            <option value="due">Follow-up due</option>
            <option value="risk">Risk level</option>
            <option value="recent">Recently updated</option>
          </select>
        </label>
      </section>

      <section className="queue-results" aria-live="polite">
        <div className="results-heading">
          <p>
            <strong>{cases.length}</strong> of {data.cases.length} current cases
          </p>
          <span>{data.notice}</span>
        </div>
        {cases.length === 0 ? (
          <EmptyState
            title="No cases match these filters"
            detail="Try clearing a filter, or review resolved cases to see recent outcomes."
          />
        ) : (
          <div className="case-list">
            {cases.map(item => (
              <CaseRow key={item.id} item={item} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function CaseRow({ item }: { item: RetentionCase }) {
  return (
    <Link href={`/clients/${item.id}`} className="case-row">
      <div className="case-row-primary">
        <div className="case-row-heading">
          <h3>{item.clientName}</h3>
          <RiskBadge risk={item.riskLevel} />
        </div>
        <p>{item.reason}</p>
        <div className="evidence-chip-row">
          <span>
            {item.consecutiveMisses} consecutive scheduled miss
            {item.consecutiveMisses === 1 ? "" : "es"}
          </span>
          <span>{item.pattern} pattern</span>
          <span>
            {item.assessmentSource === "coach-confirmed"
              ? "Coach-confirmed"
              : "Provisional assessment"}
          </span>
        </div>
      </div>
      <div className="case-row-meta">
        <span className="meta-label">Owner</span>
        <strong>{item.coachName}</strong>
        <span>{tenureLabel(item.startDate)}</span>
      </div>
      <div className="case-row-meta case-row-action">
        <span className="meta-label">Next action</span>
        <strong>{item.recommendedAction}</strong>
        <span className={isOverdue(item.followUpDue) ? "due-overdue" : ""}>
          <CalendarClock size={14} aria-hidden="true" />
          {dueLabel(item.followUpDue)}
        </span>
      </div>
      <div className="case-row-meta">
        <StatusBadge status={item.status} />
        <span>{renewalLabel(item.endDate)}</span>
      </div>
      <ChevronRight className="case-row-chevron" size={19} aria-hidden="true" />
    </Link>
  );
}

function sortCases(left: RetentionCase, right: RetentionCase, order: string) {
  if (order === "risk") {
    const score: Record<RiskLevel, number> = {
      RED: 0,
      YELLOW: 1,
      GREEN: 2,
      "INSUFFICIENT DATA": 3,
    };
    return (
      score[left.riskLevel] - score[right.riskLevel] ||
      getDateValue(left.followUpDue) - getDateValue(right.followUpDue)
    );
  }
  if (order === "recent")
    return (
      new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()
    );
  return getDateValue(left.followUpDue) - getDateValue(right.followUpDue);
}

function LiveSignInPrompt() {
  return (
    <section className="restricted-panel">
      <h2>Sign in to review live client cases</h2>
      <p>
        Sample data stays available without login. Live records require your
        approved Google account and server-validated role.
      </p>
    </section>
  );
}

function AccessPending() {
  return (
    <section className="restricted-panel">
      <p className="eyebrow">ACCESS PENDING</p>
      <h2>This account is not approved for client data</h2>
      <p>
        Your real login is recognized, but a Head Coach must assign access
        before live cases, reports, or team data can be viewed.
      </p>
    </section>
  );
}
