import {
  EmptyState,
  ErrorState,
  InlineWarning,
  LoadingState,
  SourceBadge,
} from "@/components/retention-primitives";
import { WebhookSetup } from "@/components/WebhookSetup";
import { TrainerizeMessageSetup } from "@/components/TrainerizeMessageSetup";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import { errorText, formatDateTime } from "@/lib/retention-format";
import {
  retentionApi,
  retentionKeys,
  type SourceOwner,
  type TeamMember,
  type TrainerizeDataProbe,
  type ZoomConnectionReport,
} from "@/lib/retention-api";
import type { SourceHealth } from "@shared/retention";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  CheckCircle2,
  Database,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  UsersRound,
} from "lucide-react";
import { FormEvent, useState } from "react";
import { toast } from "sonner";

export default function SettingsPage() {
  const { dashboard, mode, auth, access, isHeadCoach, refreshWorkspace } =
    useRetentionWorkspace();
  const queryClient = useQueryClient();
  const team = useQuery({
    queryKey: retentionKeys.team,
    queryFn: retentionApi.team,
    enabled: mode === "live" && isHeadCoach,
    retry: false,
  });
  const sourceOwners = useQuery({
    queryKey: retentionKeys.sourceOwners,
    queryFn: retentionApi.sourceOwners,
    enabled: mode === "live" && isHeadCoach,
    retry: false,
  });

  const syncTrainerize = useMutation({
    mutationFn: retentionApi.syncTrainerize,
    onSuccess: async result => {
      toast.success(
        result.message ??
          "Trainerize sync requested. Source health will refresh when the run completes."
      );
      await refreshWorkspace();
    },
    onError: (error: unknown) =>
      toast.error(errorText(error, "Trainerize could not be synchronized.")),
  });

  const syncGhl = useMutation({
    mutationFn: retentionApi.syncGhl,
    onSuccess: async result => {
      toast.success(result.message);
      await Promise.all([
        refreshWorkspace(),
        queryClient.invalidateQueries({ queryKey: retentionKeys.sourceOwners }),
      ]);
    },
    onError: (error: unknown) =>
      toast.error(errorText(error, "GHL roster could not be synchronized.")),
  });

  const syncCheckins = useMutation({
    mutationFn: retentionApi.syncCheckins,
    onSuccess: async result => {
      if (result.status === "healthy") toast.success(result.message);
      else toast.error(result.message);
      await refreshWorkspace();
    },
    onError: (error: unknown) =>
      toast.error(errorText(error, "Check-in coverage could not be read.")),
  });

  const syncZoom = useMutation({
    mutationFn: retentionApi.syncZoom,
    onSuccess: async result => {
      if (result.status === "healthy") toast.success(result.message);
      else toast.error(result.message);
      await refreshWorkspace();
    },
    onError: (error: unknown) =>
      toast.error(errorText(error, "Zoom attendance could not be read.")),
  });

  const saveMember = useMutation({
    mutationFn: retentionApi.saveMember,
    onSuccess: async () => {
      toast.success("Team access mapping saved.");
      await queryClient.invalidateQueries({ queryKey: retentionKeys.team });
    },
    onError: (error: unknown) =>
      toast.error(errorText(error, "Team access could not be saved.")),
  });

  if (mode === "live" && auth.loading)
    return <LoadingState label="Checking live access" />;
  if (mode === "live" && !auth.isAuthenticated && !auth.loading)
    return <LiveSignInPrompt />;
  if (mode === "live" && access.data?.role === "pending")
    return <AccessPending email={auth.user?.email ?? null} />;
  if (dashboard.isLoading || (mode === "live" && access.isLoading))
    return <LoadingState label="Loading settings" />;
  if (dashboard.isError)
    return (
      <ErrorState
        detail={errorText(dashboard.error)}
        onRetry={() => void dashboard.refetch()}
      />
    );
  if (!dashboard.data) return null;

  return (
    <div className="page-stack">
      <section className="page-intro-split">
        <div>
          <p className="eyebrow">INTEGRATIONS & ACCESS</p>
          <h2>Source health is separate from client risk.</h2>
          <p className="page-lede">
            Connection condition never creates a missed check-in or raises a
            client’s risk. It tells the team what data needs verification.
          </p>
        </div>
        <div className="settings-access-note">
          <ShieldCheck size={20} aria-hidden="true" />
          <div>
            <strong>
              {mode === "demo"
                ? "Read-only sample setup"
                : isHeadCoach
                  ? "Head Coach controls"
                  : "Coach access"}
            </strong>
            <span>
              {mode === "demo"
                ? "Settings examples are fictional and cannot change a live connection."
                : isHeadCoach
                  ? "Live source actions and access mappings are server-authorized."
                  : "Source actions and team access are restricted to the Head Coach."}
            </span>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="section-heading">
          <div>
            <p className="eyebrow">CONNECTION COVERAGE</p>
            <h2>Authoritative sources</h2>
          </div>
          <Database size={19} aria-hidden="true" />
        </div>
        <div className="source-list">
          {dashboard.data.sources.map(source => {
            const action = sourceAction(source, {
              trainerize: syncTrainerize,
              ghl: syncGhl,
              checkins: syncCheckins,
              zoom: syncZoom,
            });
            return (
              <SourceRow
                key={source.id}
                source={source}
                canSync={mode === "live" && isHeadCoach && action !== null}
                syncing={action?.pending ?? false}
                syncLabel={action?.label ?? ""}
                onSync={() => action?.run()}
              />
            );
          })}
        </div>
        <InlineWarning>
          Connection status does not imply that every source field, historical
          record, or identity match is available. Review coverage and last
          successful sync before relying on it.
        </InlineWarning>
      </section>

      {mode === "live" && isHeadCoach ? <ZoomConnectionCard /> : null}
      {mode === "live" && isHeadCoach ? <TrainerizeDataCard /> : null}
      {mode === "live" && isHeadCoach ? <WebhookSetup /> : null}
      <TrainerizeMessageSetup />

      {mode === "demo" ? (
        <DemoSettings />
      ) : isHeadCoach ? (
        <TeamSettings
          team={team}
          sourceOwners={sourceOwners}
          pending={saveMember.isPending}
          onSave={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            saveMember.mutate({
              email: String(form.get("email")).trim(),
              name: String(form.get("name")).trim(),
              role: String(form.get("role")) as "head_coach" | "coach",
              coachId: String(form.get("coachId")).trim() || undefined,
            });
            event.currentTarget.reset();
          }}
        />
      ) : (
        <CoachSettings />
      )}
    </div>
  );
}

function ZoomConnectionCard() {
  const [report, setReport] = useState<ZoomConnectionReport | null>(null);
  const testConnection = useMutation({
    mutationFn: retentionApi.testZoomConnection,
    onSuccess: result => setReport(result),
    onError: (error: unknown) => {
      setReport(null);
      toast.error(errorText(error, "Zoom could not be checked."));
    },
  });
  return (
    <section className="settings-section">
      <div className="section-heading">
        <div>
          <p className="eyebrow">ZOOM</p>
          <h2>Test Zoom connection</h2>
        </div>
      </div>
      <p className="page-lede">
        Checks sign-in and the two approved read scopes. It does not download
        meetings or participants, and it does not show secrets. Sync Zoom
        attendance, in the source list, reads the four allowlisted group calls
        when ZOOM_SYNC_ENABLED is true. Missing reports are not absences.
      </p>
      <button
        className="button button-secondary"
        type="button"
        disabled={testConnection.isPending}
        onClick={() => testConnection.mutate()}
      >
        {testConnection.isPending ? "Checking Zoom" : "Test Zoom connection"}
      </button>
      {report ? (
        <ul className="pulse-factors">
          <li>
            <div>
              <strong>Result</strong>
              <span>{report.pass ? "Pass" : "Fail"}</span>
            </div>
            <p>{report.detail}</p>
          </li>
          <li>
            <div>
              <strong>Authentication</strong>
              <span>{report.auth}</span>
            </div>
          </li>
          <li>
            <div>
              <strong>Scopes</strong>
              <span>{report.scopes}</span>
            </div>
          </li>
        </ul>
      ) : null}
    </section>
  );
}

function TrainerizeDataCard() {
  const [client, setClient] = useState("");
  const [report, setReport] = useState<TrainerizeDataProbe | null>(null);
  const testData = useMutation({
    mutationFn: retentionApi.testTrainerizeData,
    onSuccess: result => setReport(result),
    onError: (error: unknown) => {
      setReport(null);
      toast.error(errorText(error, "Trainerize could not be checked."));
    },
  });
  return (
    <section className="settings-section">
      <div className="section-heading">
        <div>
          <p className="eyebrow">TRAINERIZE</p>
          <h2>Test Trainerize data</h2>
        </div>
      </div>
      <p className="page-lede">
        Read-only check for one active client, by email or Trainerize id. It
        uses the server token and does not show it. Nothing is saved. Message
        text, meal photos, comments, and notes are not returned. A data point
        the confirmed roster or calendar read does not include is not available.
      </p>
      <form
        className="pulse-note-form"
        onSubmit={event => {
          event.preventDefault();
          const value = client.trim();
          if (value.length < 3) return;
          testData.mutate({ client: value });
        }}
      >
        <label>
          Email or Trainerize id
          <input
            value={client}
            onChange={event => setClient(event.target.value)}
            autoComplete="off"
            maxLength={320}
            placeholder="client@example.com"
          />
        </label>
        <button className="button button-secondary" type="submit" disabled={testData.isPending || client.trim().length < 3}>
          {testData.isPending ? "Checking Trainerize" : "Test Trainerize data"}
        </button>
      </form>
      {report ? (
        <ul className="pulse-factors">
          <ProbeRow label="Nutrition, last 14 days" slice={report.nutrition} />
          <ProbeRow label="Habits, last 14 days" slice={report.habits} />
          <ProbeRow label="Program or training phase" slice={report.programPhase} />
        </ul>
      ) : null}
    </section>
  );
}

function ProbeRow({ label, slice }: { label: string; slice: TrainerizeDataProbe["nutrition"] }) {
  const range = slice.dateRange ? `${slice.dateRange.start} to ${slice.dateRange.end}` : "not available";
  return (
    <li>
      <div>
        <strong>{label}</strong>
        <span>{slice.result}</span>
      </div>
      <p>
        HTTP {slice.httpStatus ?? "not available"}. Fields: {slice.fieldNames.length ? slice.fieldNames.join(", ") : "not available"}.
        Records: {slice.recordCount ?? "not available"}. Days: {slice.dayCount ?? "not available"}. Dates: {range}.
      </p>
    </li>
  );
}

function SourceRow({
  source,
  canSync,
  syncing,
  syncLabel,
  onSync,
}: {
  source: SourceHealth;
  canSync: boolean;
  syncing: boolean;
  syncLabel: string;
  onSync: () => void;
}) {
  return (
    <article className="source-row">
      <div className="source-mark">{source.name.slice(0, 1)}</div>
      <div className="source-copy">
        <div>
          <h3>{source.name}</h3>
          <SourceBadge status={source.status} />
        </div>
        <p>{source.description}</p>
        {source.error ? (
          <small className="source-error">
            Safe status note: {source.error}
          </small>
        ) : (
          <small>
            Last successful sync: {formatDateTime(source.lastSuccessAt)}
          </small>
        )}
      </div>
      {canSync ? (
        <button
          className="button button-secondary"
          disabled={syncing}
          onClick={onSync}
        >
          {syncing ? (
            <LoaderCircle size={16} className="animate-spin" />
          ) : (
            <RefreshCw size={16} />
          )}
          {syncLabel}
        </button>
      ) : null}
    </article>
  );
}

function TeamSettings({
  team,
  sourceOwners,
  pending,
  onSave,
}: {
  team: UseQueryResult<TeamMember[], Error>;
  sourceOwners: UseQueryResult<SourceOwner[], Error>;
  pending: boolean;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <section className="settings-section team-settings">
      <div className="section-heading">
        <div>
          <p className="eyebrow">TEAM ACCESS</p>
          <h2>Approve actual account identities</h2>
        </div>
        <UsersRound size={19} aria-hidden="true" />
      </div>
      <p className="section-lede">
        Create or update a server-validated Head Coach or Coach membership.
        Coach assignment controls live client scope on the server.
      </p>
      <form className="team-form" onSubmit={onSave}>
        <label>
          Name
          <input name="name" required placeholder="Team member name" />
        </label>
        <label>
          Email
          <input
            name="email"
            required
            type="email"
            placeholder="Approved account email"
          />
        </label>
        <label>
          Role
          <select name="role" defaultValue="coach">
            <option value="coach">Coach</option>
            <option value="head_coach">Head Coach</option>
          </select>
        </label>
        <label>
          Coach assignment ID <small>(Coach only)</small>
          <input
            name="coachId"
            list="ghl-source-owner-ids"
            placeholder="Select a discovered GHL source-owner ID"
          />
        </label>
        <button className="button button-primary" disabled={pending}>
          {pending ? (
            <LoaderCircle size={16} className="animate-spin" />
          ) : (
            <UserPlus size={16} />
          )}
          Save access
        </button>
      </form>
      <datalist id="ghl-source-owner-ids">
        {sourceOwners.data?.map(owner => (
          <option key={owner.coachId} value={owner.coachId}>
            {owner.label}
          </option>
        ))}
      </datalist>
      <p className="section-lede">
        Coach login approval remains separate from source ownership. Select a
        discovered GHL source-owner ID only after the actual staff login email
        is approved; unassigned source records remain Head Coach-only.
      </p>
      {team.isLoading ? (
        <LoadingState label="Loading approved team" />
      ) : team.isError ? (
        <ErrorState
          title="Could not load team access"
          detail={errorText(team.error)}
          onRetry={() => void team.refetch()}
        />
      ) : team.data?.length ? (
        <div className="team-ledger">
          {team.data.map(member => (
            <div key={member.id}>
              <div>
                <strong>{member.name}</strong>
                <span>{member.email}</span>
              </div>
              <span>
                {member.role === "head_coach" ? "Head Coach" : "Coach"}
              </span>
              <small>
                {member.coachId
                  ? `Coach ID: ${member.coachId}`
                  : "Full team scope"}
              </small>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          title="No additional team members"
          detail="Only server-approved memberships appear here. Unapproved logins stay access-pending."
        />
      )}
    </section>
  );
}

function DemoSettings() {
  return (
    <section className="settings-section demo-settings">
      <div className="section-heading">
        <div>
          <p className="eyebrow">SAMPLE ACCESS</p>
          <h2>How live access works</h2>
        </div>
        <CheckCircle2 size={19} aria-hidden="true" />
      </div>
      <p>
        In Live mode, a signed-in account is checked against server-managed
        memberships. Head Coach controls are not exposed by changing the sample
        perspective; unapproved accounts remain access-pending.
      </p>
      <div className="settings-rule-list">
        <span>Sample status does not configure an integration.</span>
        <span>
          Trainerize is read-only and can only be synchronized by an authorized
          Head Coach in Live mode.
        </span>
        <span>
          No public demo route provisions a setup key or reveals a secret.
        </span>
      </div>
    </section>
  );
}

function CoachSettings() {
  return (
    <section className="settings-section">
      <div className="section-heading">
        <div>
          <p className="eyebrow">TEAM ACCESS</p>
          <h2>Head Coach controls</h2>
        </div>
        <ShieldCheck size={19} aria-hidden="true" />
      </div>
      <p className="section-lede">
        Your account can work with its server-scoped cases. Integration sync and
        team membership administration are available to an approved Head Coach
        only.
      </p>
    </section>
  );
}

function sourceAction(
  source: SourceHealth,
  actions: {
    trainerize: { isPending: boolean; mutate: () => void };
    ghl: { isPending: boolean; mutate: () => void };
    checkins: { isPending: boolean; mutate: () => void };
    zoom: { isPending: boolean; mutate: () => void };
  }
): { pending: boolean; label: string; run: () => void } | null {
  if (source.id === "trainerize") {
    return { pending: actions.trainerize.isPending, label: "Sync Trainerize", run: () => actions.trainerize.mutate() };
  }
  if (source.id === "ghl_roster") {
    return { pending: actions.ghl.isPending, label: "Import GHL roster", run: () => actions.ghl.mutate() };
  }
  if (source.id === "ghl_surveys") {
    return { pending: actions.checkins.isPending, label: "Read survey submissions", run: () => actions.checkins.mutate() };
  }
  if (source.id === "checkin_monitor") {
    return { pending: actions.checkins.isPending, label: "Run check-in coverage", run: () => actions.checkins.mutate() };
  }
  if (source.id === "zoom") {
    return { pending: actions.zoom.isPending, label: "Sync Zoom attendance", run: () => actions.zoom.mutate() };
  }
  return null;
}

function LiveSignInPrompt() {
  return (
    <section className="restricted-panel">
      <h2>Sign in to review live settings</h2>
      <p>
        Source health and team access are protected in Live mode. Sample
        settings remain safe to review without login.
      </p>
    </section>
  );
}

function AccessPending({ email }: { email: string | null }) {
  return (
    <section className="restricted-panel">
      <p className="eyebrow">ACCESS PENDING</p>
      <h2>Live settings are not approved for this account</h2>
      <p>
        {email
          ? `${email} is signed in, but`
          : "Your account is signed in, but"}{" "}
        no server-approved client-care membership is assigned yet.
      </p>
    </section>
  );
}
