import {
  ErrorState,
  InlineWarning,
  LoadingState,
} from "@/components/retention-primitives";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import { retentionApi, retentionKeys } from "@/lib/retention-api";
import { formatDateTime } from "@/lib/retention-format";
import type { TrainerizeMessageSetup as SetupData } from "@shared/trainerizeMessages";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  KeyRound,
  LoaderCircle,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";

// Registration must use the verified published origin, never a Preview host.
const PUBLISHED_ORIGIN = "";

/** The keyed child unmounts on identity, access or mode changes. */
export function TrainerizeMessageSetup() {
  const { mode, auth, authIdentity, access, isHeadCoach } =
    useRetentionWorkspace();
  const canRead =
    mode === "live" &&
    auth.isAuthenticated &&
    !auth.loading &&
    Boolean(authIdentity) &&
    access.isSuccess &&
    isHeadCoach;

  if (!canRead || !authIdentity) return null;
  return <AuthorizedMessageSetup key={authIdentity} identity={authIdentity} />;
}

function AuthorizedMessageSetup({ identity }: { identity: string }) {
  const queryClient = useQueryClient();
  const setupKey = retentionKeys.trainerizeMessageSetup(identity);
  const setup = useQuery({
    queryKey: setupKey,
    queryFn: retentionApi.trainerizeMessageSetup,
    retry: false,
    gcTime: 0,
  });
  // This draft belongs only to this keyed, authorized component's memory.
  // Unmounting on account, auth, mode or access changes discards it.
  const [verificationKey, setVerificationKey] = useState("");
  const [importedKeyId, setImportedKeyId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"import" | "revoke" | null>(null);
  const [notice, setNotice] = useState("");
  const mounted = useRef(false);
  const actionInFlight = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A key configured elsewhere also removes any unfinished local draft.
  useEffect(() => {
    if (!setup.isSuccess) return;
    if (setup.data.keyConfigured) setVerificationKey("");
    setImportedKeyId(null);
  }, [setup.dataUpdatedAt, setup.isSuccess, setup.data?.keyId]);

  async function importKey() {
    if (
      actionInFlight.current ||
      !setup.data?.groupId ||
      setup.data.keyConfigured ||
      importedKeyId ||
      setup.isFetching
    )
      return;
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(verificationKey)) {
      setNotice(
        "The verification key could not be accepted. Check the Trainerize-issued value and try again."
      );
      return;
    }
    actionInFlight.current = true;
    setBusy("import");
    setNotice("");
    try {
      // Never useMutation: neither the input nor a secret response belongs in a cache.
      const result = await retentionApi.importTrainerizeMessageKey({
        token: verificationKey,
      });
      if (!mounted.current) return;
      setVerificationKey("");
      setImportedKeyId(result.keyId);
      setNotice(
        "Trainerize-issued verification key imported. The first authenticated receipt and verified incoming text are still required."
      );
      await queryClient.invalidateQueries({ queryKey: setupKey, exact: true });
    } catch {
      if (mounted.current)
        setNotice(
          "The verification key import could not be confirmed. Refresh setup before trying again."
        );
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  async function revokeKey() {
    const keyId = importedKeyId ?? setup.data?.keyId;
    if (!keyId || actionInFlight.current) return;
    if (
      !window.confirm(
        "Revoke this locally imported Trainerize verification key? This stops this receiver accepting new events and stops queued message fetching with this key. It DOES NOT rotate or replace the Trainerize/provider key or change their webhook registration. Only Trainerize can supply a new provider-generated value; coordinate any replacement with support, then import it here. Existing GHL keys and webhooks are unchanged."
      )
    )
      return;
    actionInFlight.current = true;
    setBusy("revoke");
    setNotice("");
    setVerificationKey("");
    try {
      await retentionApi.revokeTrainerizeMessageKey({ keyId });
      if (!mounted.current) return;
      setImportedKeyId(null);
      setNotice(
        "Local verification key revoked. New receipts and queued fetching with it are stopped. Trainerize's provider key has not been rotated."
      );
      await queryClient.invalidateQueries({ queryKey: setupKey, exact: true });
    } catch {
      if (mounted.current)
        setNotice(
          "Revocation could not be confirmed. Refresh setup to check the active key before proceeding."
        );
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  async function copy(value: string, confirmation: string) {
    try {
      await navigator.clipboard.writeText(value);
      if (mounted.current) setNotice(confirmation);
    } catch {
      if (mounted.current)
        setNotice(
          "Clipboard access was blocked. Nothing was copied; retry from a secure browser context."
        );
    }
  }

  const data = setup.data;
  const receiverUrl = data ? `${PUBLISHED_ORIGIN}${data.receiverPath}` : "";
  const supportDraft = data ? registrationDraft(data, receiverUrl) : "";
  const keyConfigured = Boolean(data?.keyConfigured || importedKeyId);

  return (
    <section
      className="settings-section trainerize-message-setup no-record"
      aria-labelledby="trainerize-message-setup-heading"
    >
      <div className="section-heading">
        <div>
          <p className="eyebrow">TRAINERIZE INCOMING MESSAGES</p>
          <h2 id="trainerize-message-setup-heading">
            Register the dedicated message receiver.
          </h2>
        </div>
        <KeyRound size={19} aria-hidden="true" />
      </div>
      <p className="section-lede">
        Trainerize support registers the published URL and event, and Trainerize
        automatically generates the verification key at registration. Import
        their issued value here; a dashboard-generated key cannot replace it.
        Importing does not prove message delivery. This receiver is separate
        from GHL and FitMetrics; do not enter a Trainerize API token or GHL key.
        No new API token or Zapier is needed.
      </p>
      {setup.isLoading ? (
        <LoadingState label="Checking Trainerize receiver setup" />
      ) : setup.isError ? (
        <ErrorState
          title="Could not check message receiver setup"
          detail="Setup information is unavailable. No key or message content is included in this error."
          onRetry={() => void setup.refetch()}
        />
      ) : data ? (
        <>
          <div className="trainerize-message-readiness" role="status">
            <ShieldCheck size={20} aria-hidden="true" />
            <div>
              <strong>{readinessLabel(data)}</strong>
              <p>{readinessDetail(data)}</p>
            </div>
          </div>
          <dl
            className="trainerize-message-counts"
            aria-label="Message receipt and verification counts"
          >
            <div>
              <dt>Metadata queued</dt>
              <dd>{data.counts.queued}</dd>
            </div>
            <div>
              <dt>Text processed</dt>
              <dd>{data.counts.processed}</dd>
            </div>
            <div>
              <dt>Ignored</dt>
              <dd>{data.counts.ignored}</dd>
            </div>
            <div>
              <dt>Needs review</dt>
              <dd>{data.counts.review}</dd>
            </div>
            <div>
              <dt>Errors</dt>
              <dd>{data.counts.failed}</dd>
            </div>
          </dl>
          <div className="trainerize-message-fields">
            <label htmlFor="trainerize-message-url">
              Published event URL
              <input id="trainerize-message-url" readOnly value={receiverUrl} />
            </label>
            <label htmlFor="trainerize-message-group">
              Current Trainerize Group ID <small>(not a secret)</small>
              <input
                id="trainerize-message-group"
                readOnly
                value={data.groupId ?? "Not configured"}
              />
            </label>
          </div>
          <p className="section-lede">
            Event: <code>{data.eventType}</code> · Header:{" "}
            <code>{data.headerName}</code>. Import only the Trainerize-issued
            verification key used for this header, never an API token or the
            existing GHL integration key.
          </p>
          <div className="trainerize-message-actions">
            <button
              className="button button-secondary"
              onClick={() =>
                void copy(receiverUrl, "Published Trainerize event URL copied.")
              }
            >
              <Copy size={16} />
              Copy event URL
            </button>
            <button
              className="button button-secondary"
              disabled={setup.isFetching || busy !== null}
              onClick={() =>
                void queryClient.invalidateQueries({
                  queryKey: setupKey,
                  exact: true,
                })
              }
            >
              <RefreshCw
                size={16}
                className={setup.isFetching ? "animate-spin" : ""}
              />
              Refresh setup
            </button>
            <Link href="/messages" className="button button-secondary">
              <MessageSquareText size={16} />
              Review verified messages
            </Link>
          </div>
          <dl className="trainerize-message-timestamps">
            <div>
              <dt>Key imported</dt>
              <dd>{formatDateTime(data.issuedAt, "Not imported")}</dd>
            </div>
            <div>
              <dt>Last authenticated receipt</dt>
              <dd>
                {formatDateTime(data.lastAuthenticatedAt, "Not recorded")}
              </dd>
            </div>
            <div>
              <dt>Last metadata received</dt>
              <dd>{formatDateTime(data.lastReceivedAt, "Not recorded")}</dd>
            </div>
            <div>
              <dt>Last detail processed</dt>
              <dd>{formatDateTime(data.lastProcessedAt, "Not recorded")}</dd>
            </div>
          </dl>
          {data.counts.review || data.counts.failed ? (
            <InlineWarning>
              Some events need review or failed verification. Receipt
              authentication and queued metadata are not proof that message text
              was verified. Missing or excluded data never raises client risk.
            </InlineWarning>
          ) : null}
          {!data.groupId ? (
            <InlineWarning>
              The Trainerize Group ID must be configured securely on the server
              before a verification key can be imported. It cannot be changed
              from this screen.
            </InlineWarning>
          ) : null}
          {!keyConfigured ? (
            <div className="trainerize-message-secret">
              <InlineWarning>
                Obtain Trainerize’s issued value through an agreed secure
                channel and enter it only here. This input is held only in this
                screen’s memory and cleared after a successful import or when
                leaving this screen or changing accounts or access. Do not put
                it in chat, screenshots, email drafts, notes, source code or
                public links. If a key was leaked into chat, ask Trainerize for
                a provider-generated replacement; local revocation alone does
                not rotate their key.
              </InlineWarning>
              <label htmlFor="trainerize-message-secret">
                Trainerize-issued verification key
                <input
                  id="trainerize-message-secret"
                  type="password"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="no-record"
                  data-no-record="true"
                  data-1p-ignore="true"
                  data-lpignore="true"
                  data-form-type="other"
                  maxLength={256}
                  disabled={!data.groupId || busy !== null || setup.isFetching}
                  value={verificationKey}
                  onChange={event =>
                    setVerificationKey(event.currentTarget.value)
                  }
                />
              </label>
              <div className="trainerize-message-actions">
                <button
                  className="button button-secondary"
                  disabled={
                    !data.groupId ||
                    !verificationKey ||
                    busy !== null ||
                    setup.isFetching
                  }
                  onClick={() => void importKey()}
                >
                  {busy === "import" ? (
                    <LoaderCircle size={16} className="animate-spin" />
                  ) : (
                    <KeyRound size={16} />
                  )}
                  Import Trainerize verification key
                </button>
              </div>
            </div>
          ) : (
            <p className="table-footnote">
              The verification key is configured and cannot be retrieved here.
              If you lost your copy after importing it, no retrieval or
              replacement is needed. To replace a key, explicitly revoke the
              local import first; only Trainerize can supply a new value. A key
              configured here is not proof of a first authenticated receipt. If
              the key was leaked into chat, ask Trainerize for a
              provider-generated replacement; revoking locally does not rotate
              their key.
            </p>
          )}
          {data.keyId || importedKeyId ? (
            <div className="trainerize-message-actions">
              <button
                className="button button-secondary"
                disabled={busy !== null || setup.isFetching}
                onClick={() => void revokeKey()}
              >
                {busy === "revoke" ? (
                  <LoaderCircle size={16} className="animate-spin" />
                ) : null}
                Revoke locally imported verification key…
              </button>
            </div>
          ) : null}
          <section
            className="trainerize-message-registration"
            aria-labelledby="trainerize-registration-heading"
          >
            <h3 id="trainerize-registration-heading">
              Registration request for Trainerize support
            </h3>
            <p className="section-lede">
              Send this draft yourself to <strong>api@trainerize.com</strong>.
              It contains no key. Support registers the URL and event;
              Trainerize automatically generates their TR-SecretKey at
              registration. Ask support to send their issued value through an
              agreed secure channel, then import it here. Never send them a
              dashboard-generated key. No email or webhook change is sent by
              this dashboard.
            </p>
            <label
              htmlFor="trainerize-message-support-draft"
              className="sr-only"
            >
              Trainerize registration support draft without secret
            </label>
            <textarea
              id="trainerize-message-support-draft"
              readOnly
              rows={12}
              value={supportDraft}
            />
            <button
              className="button button-secondary"
              disabled={!data.groupId}
              onClick={() =>
                void copy(
                  supportDraft,
                  "Support registration draft copied without the secret key."
                )
              }
            >
              <Copy size={16} />
              Copy support draft (no key)
            </button>
            <ol>
              <li>
                Ask support to register <code>msg.received</code> for the
                current Group ID at this published event URL, preserving all
                existing webhooks.
              </li>
              <li>
                Trainerize generates the <code>TR-SecretKey</code> at
                registration. Ask support to send their issued value through an
                agreed secure channel, then use “Import Trainerize verification
                key” above. It cannot be manually replaced with a
                dashboard-generated key.
              </li>
              <li>
                After support confirms registration, arrange one incoming
                client-authored direct text test. Confirm receipt, then
                successful <code>message/get</code> verification and its
                appearance in Messages.
              </li>
            </ol>
          </section>
          <p className="table-footnote">
            The application worker checks queued metadata every{" "}
            {data.workerIntervalMinutes} minutes. Queued does not mean
            processed; the Messages page contains only successfully verified
            text.
          </p>
          <p className="table-footnote">
            Future client-authored direct text only. Group messages and
            attachments are excluded. No historical backfill or complete
            coach-reply coverage is promised. {data.historicalCoverage}
          </p>
          <p className="table-footnote">
            Read-only human review: no AI analysis, automatic replies, external
            client messages, tasks, risk changes or program changes.
          </p>
        </>
      ) : null}
      {notice ? (
        <p
          className="trainerize-message-notice"
          role="status"
          aria-live="polite"
        >
          {notice}
        </p>
      ) : null}
    </section>
  );
}

function readinessLabel(data: SetupData) {
  if (!data.keyConfigured)
    return "Published receiver ready · awaiting Trainerize-issued key";
  switch (data.state) {
    case "awaiting_key":
      return "Key configured · setup needs verification";
    case "awaiting_first_event":
      return "Key configured · waiting for Trainerize registration / first event";
    case "processing":
      return "Metadata queued · message verification pending";
    case "receiving":
      return "Verified incoming text processed";
    case "received_excluded":
      return "Event received · excluded from private text inbox";
    case "needs_review":
      return "Message verification needs review";
  }
}

function readinessDetail(data: SetupData) {
  if (!data.keyConfigured)
    return "The published address alone is not a registered or verified message integration.";
  if (data.state === "receiving")
    return "At least one incoming detail has been processed. This does not confirm every message, historical coverage or coach replies.";
  if (data.state === "received_excluded")
    return "An authenticated event arrived, but no incoming text has been verified. Excluded events are not proof that the private text connection works; arrange a client-authored direct text test.";
  if (data.state === "processing")
    return "Authenticated metadata has been received. The five-minute worker must fetch and verify message detail before any text appears.";
  if (data.state === "needs_review")
    return "Review the queued, ignored, needs-review and error counts. Excluded or unverified events do not appear as verified messages.";
  return "Trainerize support must register the event, then one incoming test must be received and verified through message/get.";
}

function registrationDraft(data: SetupData, receiverUrl: string) {
  return `To: api@trainerize.com
Subject: Register Trainerize msg.received webhook for JNK Client Care

Please register an incoming-message webhook for:
Trainerize Group ID: ${data.groupId ?? "Not configured — confirm before sending"}
Event type: ${data.eventType}
Event URL: ${receiverUrl}
Authentication header name: ${data.headerName}

Please preserve all currently registered webhooks and their existing behavior.
We understand Trainerize automatically generates the TR-SecretKey at registration and it cannot be manually replaced with a dashboard-generated key.
Please send us Trainerize's issued verification key through an agreed secure channel so our Head Coach can import that exact value into our protected dashboard. No key, Trainerize API token or GHL integration key is included in this draft.
After registration, please coordinate one client-authored incoming direct text test so we can verify receipt and the matching message/get result in our protected dashboard.
Please confirm when registration is complete. Thank you.`;
}
