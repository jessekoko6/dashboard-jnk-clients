import {
  EmptyState,
  ErrorState,
  LoadingState,
  SourceBadge,
} from "@/components/retention-primitives";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import { errorText, formatDate } from "@/lib/retention-format";
import { retentionApi, retentionKeys } from "@/lib/retention-api";
import type {
  CheckinInsightTheme,
  CheckinInsightsData,
} from "@shared/retention";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  CircleMinus,
  ExternalLink,
  LoaderCircle,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
  UsersRound,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

type InsightsWindowDays = 30 | 90 | 180;

const windowOptions: Array<{ value: InsightsWindowDays; label: string }> = [
  { value: 30, label: "Last 30 days" },
  { value: 90, label: "Last 90 days" },
  { value: 180, label: "Last 180 days" },
];

export default function InsightsPage() {
  const {
    mode,
    demoView,
    auth,
    authIdentity,
    access,
    isHeadCoach,
    refreshWorkspace,
  } = useRetentionWorkspace();
  const [windowDays, setWindowDays] = useState<InsightsWindowDays>(180);

  const isSampleHeadCoach = mode === "demo" && demoView === "head";
  const hasCurrentHeadCoachAccess =
    mode === "live" &&
    auth.isAuthenticated &&
    !auth.loading &&
    Boolean(authIdentity) &&
    access.isSuccess &&
    isHeadCoach;
  const canViewInsights = isSampleHeadCoach || hasCurrentHeadCoachAccess;
  const insights = useQuery({
    queryKey: retentionKeys.insights({ mode, windowDays }, authIdentity),
    queryFn: () => retentionApi.insights({ mode, windowDays }),
    enabled: canViewInsights,
    retry: false,
  });

  const refreshInsights = useMutation({
    mutationFn: () => retentionApi.syncCheckinInsights({ windowDays }),
    onSuccess: async () => {
      toast.success(
        "Insights refreshed. This read-only refresh sent no messages."
      );
      await Promise.all([insights.refetch(), refreshWorkspace()]);
    },
    onError: (error: unknown) =>
      toast.error(
        errorText(error, "Check-in insights could not be refreshed.")
      ),
  });

  if (mode === "live" && auth.loading)
    return <LoadingState label="Checking live access" />;

  if (mode === "live" && !auth.isAuthenticated) return <LiveSignInPrompt />;

  if (mode === "live" && !access.isSuccess && !access.isError)
    return <LoadingState label="Checking Head Coach access" />;

  if (mode === "live" && access.isError)
    return (
      <ErrorState
        title="Could not check access"
        detail={errorText(access.error, "Insights have not been loaded.")}
        onRetry={() => void access.refetch()}
      />
    );

  if (!canViewInsights)
    return (
      <RestrictedInsights
        mode={mode}
        pending={access.data?.role === "pending"}
      />
    );

  if (insights.isLoading)
    return <LoadingState label="Reviewing written check-in feedback" />;

  if (insights.isError)
    return (
      <ErrorState
        title="Could not load check-in insights"
        detail={errorText(insights.error)}
        onRetry={() => void insights.refetch()}
      />
    );

  if (!insights.data) return null;

  const data = insights.data;
  const showReportedBy = mode === "live" && isHeadCoach;

  return (
    <div className="page-stack insights-page">
      <section className="page-intro-split insights-intro">
        <div>
          <p className="eyebrow">CHECK-IN INSIGHTS</p>
          <h2>Listen for the patterns clients are naming.</h2>
          <p className="page-lede">
            Team-level signals from written check-in feedback help guide a human
            review. They are not a diagnosis, a client score, or an automatic
            workflow.
          </p>
        </div>
        {mode === "live" ? (
          <div className="insights-actions-wrap">
            <div className="insights-refresh-wrap">
              <button
                className="button button-secondary"
                disabled={refreshInsights.isPending}
                aria-describedby="refresh-insights-note"
                onClick={() => refreshInsights.mutate()}
              >
                {refreshInsights.isPending ? (
                  <LoaderCircle size={16} className="animate-spin" />
                ) : (
                  <RefreshCw size={16} />
                )}
                Refresh insights
              </button>
              <p id="refresh-insights-note">
                Read-only refresh. It sends no messages and makes no program
                changes.
              </p>
            </div>
            {mode === "live" && hasCurrentHeadCoachAccess ? (
              <div className="insights-report-link">
                <a
                  className="button button-secondary"
                  href="/api/reports/program-support-communication.md"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-describedby="live-support-communication-review-note"
                >
                  <ExternalLink size={16} aria-hidden="true" />
                  Open live support &amp; communication review
                </a>
                <p id="live-support-communication-review-note">
                  It refreshes from protected Insights data when opened.
                  Entries are newest first, with older entries last. The
                  normal Insights survey sync runs every 15 minutes; responses
                  not yet imported or classified are not included.
                </p>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <section
        className="insights-method-note"
        aria-label="How insights are used"
      >
        <MessageSquareText size={20} aria-hidden="true" />
        <p>
          <strong>Written feedback only.</strong> This uses only written
          check-in feedback; it excludes buttons, checkboxes, dropdowns, and
          numeric answers. Findings are client-reported and human-reviewed. No
          messages or program changes are automatic.
        </p>
      </section>

      <section className="insights-controls" aria-label="Insights window">
        <label className="filter-select">
          <span>Feedback window</span>
          <select
            value={windowDays}
            onChange={event =>
              setWindowDays(Number(event.target.value) as InsightsWindowDays)
            }
          >
            {windowOptions.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <p>
          Counts are based on submissions received during the selected window.
        </p>
      </section>

      <InsightsStatusStrip data={data} />

      <section
        className="insights-lenses"
        aria-label="Check-in feedback themes"
      >
        <ThemeSection
          title="Problems & Concerns"
          eyebrow="TEAM-LEVEL FRICTION"
          themes={data.concerns}
          lens="concern"
          showReportedBy={showReportedBy}
        />
        <ThemeSection
          title="What is Working"
          eyebrow="STRENGTHS TO PRESERVE"
          themes={data.working}
          lens="working"
          showReportedBy={showReportedBy}
        />
      </section>
    </div>
  );
}

function InsightsStatusStrip({ data }: { data: CheckinInsightsData }) {
  return (
    <section
      className="insights-status-strip"
      aria-label="Insights source and coverage"
    >
      <div className="insights-source-summary">
        <span className="meta-label">Source health</span>
        <strong>{data.sourceStatus.name}</strong>
        <SourceBadge status={data.sourceStatus.status} />
        <small>
          {data.sourceStatus.error ?? data.sourceStatus.description}
        </small>
      </div>
      <div>
        <span className="meta-label">Window</span>
        <strong>
          {formatDate(data.window.startAt, "Not available")} –{" "}
          {formatDate(data.window.endAt, "Not available")}
        </strong>
      </div>
      <div>
        <span className="meta-label">Written submissions analyzed</span>
        <strong>{data.analyzedSubmissions}</strong>
      </div>
      <div>
        <span className="meta-label">Classified</span>
        <strong>{data.classifiedSubmissions}</strong>
      </div>
      <div>
        <span className="meta-label">Pending review</span>
        <strong>{data.pendingSubmissions}</strong>
      </div>
      <p className="insights-context-note">
        <span className="meta-label">Context</span>
        {data.contextNote}
      </p>
    </section>
  );
}

function ThemeSection({
  title,
  eyebrow,
  themes,
  lens,
  showReportedBy,
}: {
  title: string;
  eyebrow: string;
  themes: CheckinInsightTheme[];
  lens: CheckinInsightTheme["lens"];
  showReportedBy: boolean;
}) {
  return (
    <section className={`insights-lens insights-lens-${lens}`}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2>{title}</h2>
        </div>
        {lens === "concern" ? (
          <ShieldCheck size={19} aria-hidden="true" />
        ) : (
          <CheckCircle2 size={19} aria-hidden="true" />
        )}
      </div>
      <p className="section-lede">
        {lens === "concern"
          ? "Potential friction to discuss as a team, not a client-by-client judgment."
          : "Client-reported strengths worth preserving or expanding through human review."}
      </p>
      {themes.length ? (
        <div className="insights-theme-list">
          {themes.map(theme => (
            <ThemeCard
              key={theme.key}
              theme={theme}
              showReportedBy={showReportedBy}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          title={`No ${title.toLowerCase()} in this window`}
          detail="No themes were returned for the written feedback currently available."
        />
      )}
    </section>
  );
}

function ThemeCard({
  theme,
  showReportedBy,
}: {
  theme: CheckinInsightTheme;
  showReportedBy: boolean;
}) {
  const trend = trendPresentation(theme.trend);
  const ideasTitle =
    theme.lens === "concern"
      ? "Possible team-level solutions"
      : "Preserve / do more of";

  return (
    <article className="insights-theme-card">
      <header className="insights-theme-header">
        <div>
          <h3>{theme.label}</h3>
          <span className="insights-confidence">
            {theme.confidence} confidence
          </span>
        </div>
        <div
          className="insights-counts"
          aria-label={`${theme.count} reports, ${formatShare(theme.share)} share`}
        >
          <strong>{theme.count}</strong>
          <span>{formatShare(theme.share)} share</span>
        </div>
      </header>

      <div className="insights-trend">
        <trend.Icon size={16} aria-hidden="true" />
        <span>{trend.label}</span>
        <small>
          Recent {theme.recentCount} · Previous {theme.previousCount}
        </small>
      </div>

      <div className="insights-theme-detail">
        <span className="meta-label">Prompt sources</span>
        <div className="insights-chip-row">
          {theme.promptSources.length ? (
            theme.promptSources.map(source => (
              <span key={source}>{source}</span>
            ))
          ) : (
            <span>Not available</span>
          )}
        </div>
      </div>

      {theme.excerpt ? (
        <blockquote className="insights-excerpt">“{theme.excerpt}”</blockquote>
      ) : null}

      <div className="insights-ideas">
        <span className="meta-label">{ideasTitle}</span>
        {theme.ideas.length ? (
          <ul>
            {theme.ideas.map(idea => (
              <li key={idea}>{idea}</li>
            ))}
          </ul>
        ) : (
          <p>Human-reviewed ideas have not been added.</p>
        )}
        <small>
          Ideas are for team review only; they take no action automatically.
        </small>
      </div>

      {showReportedBy ? <ReportedBy theme={theme} /> : null}
    </article>
  );
}

function ReportedBy({ theme }: { theme: CheckinInsightTheme }) {
  return (
    <section className="insights-reported">
      <div className="insights-reported-heading">
        <div>
          <span className="meta-label">Reported by</span>
          <h4>Current client and GHL owner context</h4>
        </div>
        <UsersRound size={17} aria-hidden="true" />
      </div>

      {theme.clients.length ? (
        <ul className="insights-client-list">
          {theme.clients.map(client => (
            <li
              key={`${client.clientName}-${client.submittedAt}-${client.promptSource}`}
              >
              <strong>{client.clientName}</strong>
              <span>Current GHL owner: {client.ownerName}</span>
              <small>
                Submitted {formatDate(client.submittedAt, "Date not available")}{" "}
                · {client.promptSource}
              </small>
              <section
                className="insights-checkin-responses"
                aria-label="Exact written check-in response"
              >
                <span className="meta-label">
                  Exact written check-in response
                </span>
                {client.responses.length ? (
                  <dl>
                    {client.responses.map((response, index) => (
                      <div key={`${response.promptSource}-${index}`}>
                        <dt>{response.promptSource}</dt>
                        <dd>{response.responseText}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p>No exact written response was returned for this entry.</p>
                )}
              </section>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted-copy">
          No reported-by entries were returned for this theme.
        </p>
      )}

      <div className="insights-coach-pattern">
        <span className="meta-label">Coach pattern</span>
        {theme.coachCounts.length ? (
          <ul>
            {theme.coachCounts.map(item => (
              <li key={item.ownerName}>
                <span>{item.ownerName}</span>
                <strong>{item.count}</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p>No recurring coach pattern was returned.</p>
        )}
      </div>
    </section>
  );
}

function LiveSignInPrompt() {
  return (
    <section className="restricted-panel">
      <h2>Sign in to review live check-in insights</h2>
      <p>
        Written-feedback themes and names are restricted to an approved Head
        Coach. No insights have been requested for this session.
      </p>
    </section>
  );
}

function RestrictedInsights({
  mode,
  pending,
}: {
  mode: "demo" | "live";
  pending: boolean;
}) {
  const title =
    mode === "demo"
      ? "Switch the sample perspective to Head Coach"
      : pending
        ? "Live insights access is pending"
        : "Check-in insights are Head Coach-only";
  const detail =
    mode === "demo"
      ? "Fictional insights can be reviewed only from the Head Coach sample perspective. No live data has been requested."
      : pending
        ? "This signed-in account does not yet have approved Head Coach access. No themes or client names have been loaded."
        : "Coaches can work with their scoped cases, but written-feedback insights are reserved for an approved Head Coach. No themes or client names have been loaded.";

  return (
    <section className="restricted-panel">
      {pending ? <p className="eyebrow">ACCESS PENDING</p> : null}
      <h2>{title}</h2>
      <p>{detail}</p>
    </section>
  );
}

function formatShare(value: number) {
  const percent = value <= 1 ? value * 100 : value;
  return `${Math.round(percent)}%`;
}

function trendPresentation(trend: CheckinInsightTheme["trend"]) {
  if (trend === "up")
    return { Icon: ArrowUpRight, label: "More reports than the prior period" };
  if (trend === "down")
    return {
      Icon: ArrowDownRight,
      label: "Fewer reports than the prior period",
    };
  if (trend === "flat")
    return {
      Icon: CircleMinus,
      label: "Similar report volume to the prior period",
    };
  return { Icon: CircleMinus, label: "Not enough comparison data" };
}
