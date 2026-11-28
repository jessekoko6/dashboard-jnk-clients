import type { ReactNode } from "react";
import type { CaseStatus, RiskLevel, SourceHealth } from "@shared/retention";
import {
  AlertCircle,
  CheckCircle2,
  CircleAlert,
  Info,
  LoaderCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { riskClass, sourceClass, statusClass } from "@/lib/retention-format";

export function RiskBadge({ risk }: { risk: RiskLevel }) {
  return <span className={cn("risk-badge", riskClass(risk))}>{risk}</span>;
}

export function StatusBadge({ status }: { status: CaseStatus }) {
  return (
    <span className={cn("status-badge", statusClass(status))}>{status}</span>
  );
}

export function SourceBadge({ status }: { status: SourceHealth["status"] }) {
  return (
    <span className={cn("source-badge", sourceClass(status))}>
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function ModeNotice({
  mode,
  children,
}: {
  mode: "demo" | "live";
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mode-notice",
        mode === "demo" ? "mode-notice-demo" : "mode-notice-live"
      )}
      role="status"
    >
      <Info size={16} aria-hidden="true" />
      <div>
        <strong>{mode === "demo" ? "SAMPLE DATA" : "LIVE MODE"}</strong>
        <span>
          {children ??
            (mode === "demo"
              ? " Fictional demonstration only. No live client messages will be sent."
              : " Access and client data are determined by the server.")}
        </span>
      </div>
    </div>
  );
}

export function LoadingState({
  label = "Loading workspace",
}: {
  label?: string;
}) {
  return (
    <div className="state-panel state-loading" role="status" aria-live="polite">
      <LoaderCircle size={20} className="animate-spin" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorState({
  title = "Could not load this view",
  detail,
  onRetry,
}: {
  title?: string;
  detail: string;
  onRetry?: () => void;
}) {
  return (
    <section className="state-panel state-error" role="alert">
      <CircleAlert size={20} aria-hidden="true" />
      <div>
        <h2>{title}</h2>
        <p>{detail}</p>
        {onRetry ? (
          <button className="text-button" onClick={onRetry}>
            Try again
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function EmptyState({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <section className="state-panel state-empty">
      <CheckCircle2 size={22} aria-hidden="true" />
      <div>
        <h2>{title}</h2>
        <p>{detail}</p>
        {action}
      </div>
    </section>
  );
}

export function RequiredDot() {
  return (
    <span className="required-dot" aria-hidden="true">
      *
    </span>
  );
}

export function InlineWarning({ children }: { children: ReactNode }) {
  return (
    <p className="inline-warning">
      <AlertCircle size={15} aria-hidden="true" />
      {children}
    </p>
  );
}
