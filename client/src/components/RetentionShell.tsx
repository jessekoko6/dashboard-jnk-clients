import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import { startLogin } from "@/const";
import { formatDate } from "@/lib/retention-format";
import { Menu, RefreshCw, ShieldCheck, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { ModeNotice } from "./retention-primitives";

const navigation = [
  { path: "/", label: "Pulse", short: "Pulse" },
  { path: "/queue", label: "Action queue", short: "Queue" },
  { path: "/follow-ups", label: "Follow-ups", short: "Follow-ups" },
  { path: "/insights", label: "Check-in insights", short: "Insights" },
  { path: "/messages", label: "Messages", short: "Messages" },
  { path: "/reports", label: "Reports", short: "Reports" },
  { path: "/settings", label: "Settings", short: "Settings" },
];

const pageTitle = (path: string) => {
  if (path.startsWith("/clients/")) return "Client case";
  return navigation.find(item => item.path === path)?.label ?? "Client care";
};

export function RetentionShell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const {
    auth,
    dashboard,
    mode,
    setMode,
    demoView,
    setDemoView,
    demoCoachId,
    setDemoCoachId,
    access,
    isHeadCoach,
    authIdentity,
    refreshWorkspace,
  } = useRetentionWorkspace();

  const title = pageTitle(location);
  const canChooseDemoCoach = mode === "demo" && dashboard.data?.coaches.length;
  const accessLabel =
    mode === "demo"
      ? `${demoView === "head" ? "Head Coach" : "Coach"} perspective · Demo`
      : access.data?.role === "head_coach"
        ? "Head Coach · Live"
        : access.data?.role === "coach"
          ? "Coach · Live"
          : "Live access pending";

  const nav = (mobile = false) => (
    <nav
      className={mobile ? "mobile-nav-list" : "rail-nav"}
      aria-label="Main navigation"
    >
      {navigation
        .filter(
          item =>
            item.path !== "/messages" ||
            (mode === "live" &&
              isHeadCoach &&
              access.isSuccess &&
              auth.isAuthenticated &&
              !auth.loading &&
              Boolean(authIdentity))
        )
        .map(item => {
          const active =
            item.path === "/"
              ? location === "/"
              : location.startsWith(item.path);
          return (
            <Link
              key={item.path}
              href={item.path}
              className={active ? "nav-link nav-link-active" : "nav-link"}
              onClick={() => setMobileOpen(false)}
            >
              <span>{mobile ? item.label : item.short}</span>
            </Link>
          );
        })}
    </nav>
  );

  return (
    <div className="care-app-shell">
      <aside className="care-rail">
        <Link href="/" className="wordmark" aria-label="JNK Client Care home">
          <span>JNK</span>
          <i />
          <small>
            CLIENT
            <br />
            CARE
          </small>
        </Link>
        {nav()}
        <div className="rail-footer">
          <span className="rail-role">
            <ShieldCheck size={14} aria-hidden="true" />
            {accessLabel}
          </span>
          {dashboard.data?.monitoringStartedAt ? (
            <span>
              Monitoring since {formatDate(dashboard.data.monitoringStartedAt)}
            </span>
          ) : null}
        </div>
      </aside>

      <div className="care-mobile-bar">
        <button
          className="icon-control"
          aria-label="Open menu"
          onClick={() => setMobileOpen(true)}
        >
          <Menu size={20} />
        </button>
        <Link href="/" className="wordmark wordmark-mobile">
          <span>JNK</span>
          <i />
          <small>CLIENT CARE</small>
        </Link>
        <button
          className="icon-control"
          aria-label="Refresh workspace"
          onClick={() => void refreshWorkspace()}
        >
          <RefreshCw size={18} />
        </button>
      </div>

      {mobileOpen ? (
        <div
          className="mobile-nav-backdrop"
          onMouseDown={() => setMobileOpen(false)}
        >
          <aside
            className="mobile-nav-panel"
            onMouseDown={event => event.stopPropagation()}
          >
            <div className="mobile-nav-header">
              <span className="eyebrow">JNK / CLIENT CARE</span>
              <button
                className="icon-control"
                aria-label="Close menu"
                onClick={() => setMobileOpen(false)}
              >
                <X size={20} />
              </button>
            </div>
            {nav(true)}
            <p className="mobile-nav-role">{accessLabel}</p>
          </aside>
        </div>
      ) : null}

      <main className="care-main">
        <header className="care-header">
          <div>
            <p className="eyebrow">RETENTION OPERATIONS</p>
            <h1>{title}</h1>
          </div>
          <div className="header-actions">
            <div className="mode-switch" role="group" aria-label="Data mode">
              <button
                className={mode === "demo" ? "mode-switch-active" : ""}
                onClick={() => setMode("demo")}
              >
                Sample
              </button>
              <button
                className={mode === "live" ? "mode-switch-active" : ""}
                onClick={() => setMode("live")}
              >
                Live
              </button>
            </div>
            {mode === "demo" ? (
              <div
                className="demo-perspective"
                aria-label="Sample data perspective"
              >
                <label htmlFor="demo-view">View</label>
                <select
                  id="demo-view"
                  value={demoView}
                  onChange={event => {
                    const nextView = event.target.value as "head" | "coach";
                    setDemoView(nextView);
                    if (nextView === "coach" && !demoCoachId) {
                      setDemoCoachId(dashboard.data?.coaches[0]?.id);
                    }
                  }}
                >
                  <option value="head">Head Coach</option>
                  <option value="coach">Sample Coach</option>
                </select>
                {demoView === "coach" && canChooseDemoCoach ? (
                  <select
                    aria-label="Sample coach"
                    value={demoCoachId ?? ""}
                    onChange={event =>
                      setDemoCoachId(event.target.value || undefined)
                    }
                  >
                    <option value="">Assigned sample queue</option>
                    {dashboard.data?.coaches.map(coach => (
                      <option key={coach.id} value={coach.id}>
                        {coach.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            ) : !auth.isAuthenticated ? (
              <button className="button button-primary" onClick={startLogin}>
                Sign in for live
              </button>
            ) : (
              <div className="identity-block">
                <span>{auth.user?.name ?? "Authenticated user"}</span>
                <button
                  className="text-button"
                  onClick={() => void auth.logout()}
                >
                  Sign out
                </button>
              </div>
            )}
            <button
              className="icon-control refresh-control"
              aria-label="Refresh workspace"
              onClick={() => void refreshWorkspace()}
            >
              <RefreshCw size={17} />
            </button>
          </div>
        </header>

        <ModeNotice mode={mode}>
          {mode === "demo"
            ? " Fictional sample records for demonstration. Preview-only actions do not save and no client messages will be sent."
            : " Live access is permissioned by the server. This workspace never sends client messages."}
        </ModeNotice>
        {children}
      </main>
    </div>
  );
}
