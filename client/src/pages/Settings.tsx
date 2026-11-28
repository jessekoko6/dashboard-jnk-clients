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
import { FormEvent } from "react";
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
          {dashboard.data.sources.map(source => (
            <SourceRow
              key={source.id}
              source={source}
              canSync={
                mode === "live" &&
                isHeadCoach &&
                (isTrainerize(source) || isGhlRoster(source))
              }
              syncing={
                isTrainerize(source)
                  ? syncTrainerize.isPending
                  : syncGhl.isPending
              }
              syncLabel={
                isTrainerize(source) ? "Sync Trainerize" : "Import GHL roster"
              }
              onSync={() => {
                if (isTrainerize(source)) syncTrainerize.mutate();
                else syncGhl.mutate();
              }}
            />
          ))}
        </div>
        <InlineWarning>
          Connection status does not imply that every source field, historical
          record, or identity match is available. Review coverage and last
          successful sync before relying on it.
        </InlineWarning>
      </section>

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

function isTrainerize(source: SourceHealth) {
  return source.id === "trainerize";
}

function isGhlRoster(source: SourceHealth) {
  return source.id === "ghl_roster";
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
