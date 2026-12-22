import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import { startLogin } from "@/const";
import LoginPage from "@/pages/Login";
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
    access,
    isHeadCoach,
    authIdentity,
    refreshWorkspace,
  } = useRetentionWorkspace();

  if (auth.loading) {
    return (
      <div className="login-page">
        <p>Checking sign-in…</p>
      </div>
    );
  }

  if (!auth.isAuthenticated) {
    return <LoginPage />;
  }

  const title = pageTitle(location);
  const accessLabel =
    access.data?.role === "head_coach"
      ? "Head Coach"
      : access.data?.role === "coach"
        ? "Coach"
        : auth.isAuthenticated
          ? "Access pending"
          : "Sign in";

  const nav = (mobile = false) => (
    <nav
      className={mobile ? "mobile-nav-list" : "rail-nav"}
      aria-label="Main navigation"
    >
      {navigation
        .filter(
          item =>
            item.path !== "/messages" ||
            (isHeadCoach &&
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
            {!auth.isAuthenticated ? (
              <button className="button button-primary" onClick={startLogin}>
                Sign in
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
          Live access is permissioned by the server. This workspace never sends client messages.
        </ModeNotice>
        {children}
      </main>
    </div>
  );
}
