import {
  EmptyState,
  ErrorState,
  LoadingState,
  RiskBadge,
} from "@/components/retention-primitives";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import { errorText, formatDate } from "@/lib/retention-format";
import type { ReportMetric } from "@shared/retention";
import { BarChart3, BookOpenCheck, CircleSlash2 } from "lucide-react";

export default function ReportsPage() {
  const { dashboard, mode, access, auth } = useRetentionWorkspace();

  if (mode === "live" && auth.loading)
    return <LoadingState label="Checking live access" />;
  if (mode === "live" && !access.isLoading && !access.data && !access.error)
    return <LiveSignInPrompt />;
  if (mode === "live" && access.data?.role === "pending")
    return <AccessPending />;
  if (dashboard.isLoading)
    return <LoadingState label="Loading recorded outcomes" />;
  if (dashboard.isError)
    return (
      <ErrorState
        detail={errorText(dashboard.error)}
        onRetry={() => void dashboard.refetch()}
      />
    );
  if (!dashboard.data) return null;

  const data = dashboard.data;
  return (
    <div className="page-stack">
      <section className="page-intro-split report-intro">
        <div>
          <p className="eyebrow">RECORDED OUTCOMES</p>
          <h2>Learn from evidence, not missing data.</h2>
          <p className="page-lede">
            Metrics use the recorded history and their denominator. A measure
            remains unavailable until its coverage supports a valid result.
          </p>
        </div>
        <div className="coverage-note">
          <BookOpenCheck size={19} aria-hidden="true" />
          <div>
            <strong>Monitoring coverage</strong>
            <span>
              {data.monitoringStartedAt
                ? `Started ${formatDate(data.monitoringStartedAt)}`
                : "Baseline not available"}
            </span>
          </div>
        </div>
      </section>

      <section
        className="risk-summary-band"
        aria-label="Current recorded risk overview"
      >
        <div>
          <span>Current high risk</span>
          <strong>{data.summary.highRisk}</strong>
          <RiskBadge risk="RED" />
        </div>
        <div>
          <span>Early warning</span>
          <strong>{data.summary.earlyWarning}</strong>
          <RiskBadge risk="YELLOW" />
        </div>
        <div>
          <span>Improving</span>
          <strong>{data.summary.improving}</strong>
          <span className="plain-status">Recorded case status</span>
        </div>
        <div>
          <span>Follow-ups due</span>
          <strong>{data.summary.followUpsDue}</strong>
          <span className="plain-status">Assigned coach work</span>
        </div>
      </section>

      <section className="report-section">
        <div className="section-heading">
          <div>
            <p className="eyebrow">AVAILABLE MEASURES</p>
            <h2>Outcome ledger</h2>
          </div>
          <BarChart3 size={19} aria-hidden="true" />
        </div>
        {data.reports.length ? (
          <div className="metric-ledger">
            {data.reports.map(metric => (
              <MetricRow key={metric.label} metric={metric} />
            ))}
          </div>
        ) : (
          <EmptyState
            title="No recorded outcome metrics yet"
            detail="Metrics will appear as cases receive documented outcomes and coverage becomes sufficient."
          />
        )}
      </section>

      <section className="report-method-note">
        <CircleSlash2 size={18} aria-hidden="true" />
        <p>
          <strong>What is not shown as zero:</strong> unsupported cancellation,
          renewal, barrier, and pattern measures are labeled{" "}
          <em>Not available</em> instead of being calculated from absent
          history.
        </p>
      </section>
    </div>
  );
}

function MetricRow({ metric }: { metric: ReportMetric }) {
  const available = metric.value !== null;
  return (
    <article
      className={available ? "metric-row" : "metric-row metric-row-unavailable"}
    >
      <div>
        <h3>{metric.label}</h3>
        <p>{metric.explanation}</p>
      </div>
      <div className="metric-value">
        <strong>{available ? formatMetric(metric) : "Not available"}</strong>
        {available &&
        metric.denominator !== undefined &&
        metric.denominator !== null ? (
          <span>of {metric.denominator} recorded</span>
        ) : null}
      </div>
    </article>
  );
}

function formatMetric(metric: ReportMetric) {
  if (metric.value === null) return "Not available";
  const unit = metric.unit ?? "";
  if (unit === "%") return `${metric.value}%`;
  return `${metric.value}${unit ? ` ${unit}` : ""}`;
}

function LiveSignInPrompt() {
  return (
    <section className="restricted-panel">
      <h2>Sign in to review live outcomes</h2>
      <p>
        Live reports are scoped by the server to your approved role and client
        assignments.
      </p>
    </section>
  );
}

function AccessPending() {
  return (
    <section className="restricted-panel">
      <p className="eyebrow">ACCESS PENDING</p>
      <h2>Live outcome reporting is not available yet</h2>
      <p>
        This account has no approved client-data membership. No report values
        have been loaded.
      </p>
    </section>
  );
}
