import { ErrorState, LoadingState } from "@/components/retention-primitives";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import { retentionApi, retentionKeys } from "@/lib/retention-api";
import { formatDateTime } from "@/lib/retention-format";
import type { TrainerizeMessageItem } from "@shared/trainerizeMessages";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Clock3,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";
import { Link } from "wouter";

export default function MessagesPage() {
  const { mode, auth, authIdentity, access, isHeadCoach } =
    useRetentionWorkspace();
  const canRead =
    mode === "live" &&
    auth.isAuthenticated &&
    !auth.loading &&
    Boolean(authIdentity) &&
    access.isSuccess &&
    isHeadCoach;

  if (mode === "demo")
    return (
      <RestrictedMessages
        title="Messages are available only to the live Head Coach"
        detail="No sample messages stand in for real client conversations. Switch to Live and sign in with an approved Head Coach account to review verified incoming text. No inbox data has been requested."
      />
    );
  if (auth.loading) return <LoadingState label="Checking live access" />;
  if (!auth.isAuthenticated)
    return (
      <RestrictedMessages
        title="Sign in to review incoming messages"
        detail="Incoming client text is private and restricted to an approved Head Coach. No inbox data has been requested."
      />
    );
  if (!authIdentity)
    return (
      <RestrictedMessages
        title="Current account identity could not be verified"
        detail="A current authenticated identity is required before requesting any inbox data."
      />
    );
  if (!access.isSuccess && !access.isError)
    return <LoadingState label="Checking current Head Coach access" />;
  if (access.isError)
    return (
      <ErrorState
        title="Could not verify message access"
        detail="No messages have been loaded. Retry the access check before continuing."
        onRetry={() => void access.refetch()}
      />
    );
  if (!canRead)
    return (
      <RestrictedMessages
        title={
          access.data?.role === "pending"
            ? "Messages access is pending"
            : "Incoming messages are Head Coach-only"
        }
        detail="Coach and pending accounts cannot request or view message text, client names or message metadata from this inbox."
      />
    );

  // Unmount all message and cursor state immediately on account/access changes.
  return <AuthorizedInbox key={authIdentity} identity={authIdentity} />;
}

function AuthorizedInbox({ identity }: { identity: string }) {
  const queryClient = useQueryClient();
  const [cursors, setCursors] = useState<Array<string | undefined>>([
    undefined,
  ]);
  const cursor = cursors[cursors.length - 1];
  const inbox = useQuery({
    queryKey: retentionKeys.trainerizeMessageInbox(identity, cursor),
    queryFn: () => retentionApi.trainerizeMessageInbox({ cursor, limit: 25 }),
    retry: false,
    gcTime: 0,
    // No placeholder/previous data: another cursor or identity must load afresh.
  });

  function refreshInbox() {
    // Refresh only this account's inbox resource, not all retention data or sources.
    return queryClient.invalidateQueries({
      queryKey: ["retention", "trainerizeMessageInbox", identity],
    });
  }

  return (
    <div className="page-stack trainerize-messages-page no-record">
      <section className="page-intro-split">
        <div>
          <p className="eyebrow">INCOMING CLIENT TEXT</p>
          <h2>Verified messages for human review.</h2>
          <p className="page-lede">
            Only successfully verified, client-authored Trainerize direct text
            appears here. No AI analysis, automatic replies, tasks or risk
            changes are made from messages.
          </p>
        </div>
        <div className="trainerize-message-actions">
          <button
            className="button button-secondary"
            disabled={inbox.isFetching}
            onClick={() => void refreshInbox()}
          >
            <RefreshCw
              size={16}
              className={inbox.isFetching ? "animate-spin" : ""}
            />
            Refresh inbox
          </button>
          <Link className="text-button" href="/settings">
            Receiver setup
          </Link>
        </div>
      </section>

      <section
        className="trainerize-message-readiness"
        aria-label="Message coverage and privacy"
      >
        <ShieldCheck size={20} aria-hidden="true" />
        <div>
          <strong>Private · live Head Coach review</strong>
          <p>
            Future incoming direct text only, after Trainerize registration and
            verification. Group messages and attachments are excluded; no
            historical backfill or complete coach-reply coverage is promised.
            Queued metadata is not a verified message. The worker checks every
            five minutes.
          </p>
          {inbox.data?.coverage && !inbox.isError ? (
            <p>{inbox.data.coverage}</p>
          ) : null}
        </div>
      </section>

      {inbox.isLoading ? (
        <LoadingState label="Loading verified incoming messages" />
      ) : inbox.isError ? (
        <ErrorState
          title="Could not load incoming messages"
          detail="The protected inbox is unavailable. No message content or source detail is included in this error."
          onRetry={() => void refreshInbox()}
        />
      ) : inbox.data ? (
        <>
          {inbox.data.items.length ? (
            <section
              className="trainerize-message-list"
              aria-label="Verified incoming direct text messages"
            >
              {inbox.data.items.map(item => (
                <MessageCard key={item.id} item={item} />
              ))}
            </section>
          ) : (
            <section className="state-panel trainerize-message-empty">
              <Clock3 size={22} aria-hidden="true" />
              <div>
                <h2>
                  {cursor
                    ? "No verified messages on this page"
                    : "Waiting for Trainerize registration / first verified incoming message"}
                </h2>
                <p>
                  {cursor
                    ? "Return to an earlier page or refresh the inbox. No unverified text is shown."
                    : "A published receiver or configured key does not prove delivery. Trainerize support must register msg.received, then an incoming client-authored direct text test must pass message/get verification. Check setup for queued metadata, processed detail, review items and errors."}
                </p>
                <Link href="/settings" className="text-button">
                  Review receiver setup
                </Link>
              </div>
            </section>
          )}
          <div
            className="trainerize-message-pagination"
            aria-label="Messages pagination"
          >
            <p className="table-footnote">
              Page {cursors.length} · {inbox.data.items.length} verified message
              {inbox.data.items.length === 1 ? "" : "s"} · up to 25 per page
            </p>
            <div className="trainerize-message-actions">
              <button
                className="button button-secondary"
                disabled={cursors.length === 1 || inbox.isFetching}
                onClick={() => setCursors(current => current.slice(0, -1))}
              >
                <ArrowLeft size={16} />
                Previous
              </button>
              <button
                className="button button-secondary"
                disabled={!inbox.data.nextCursor || inbox.isFetching}
                onClick={() => {
                  const next = inbox.data?.nextCursor;
                  if (next) setCursors(current => [...current, next]);
                }}
              >
                Next 25
                <ArrowRight size={16} />
              </button>
            </div>
          </div>
        </>
      ) : null}
      <p className="table-footnote">
        This inbox sends no external messages and makes no program or billing
        changes. Missing, excluded or delayed messages never imply non-response
        or client risk.
      </p>
    </div>
  );
}

function MessageCard({ item }: { item: TrainerizeMessageItem }) {
  return (
    <article className="trainerize-message-card">
      <header>
        <div>
          <h3>
            <Link href={`/clients/${encodeURIComponent(item.clientId)}`}>
              {item.clientName}
            </Link>
          </h3>
          <p>
            Current GHL Contact Owner:{" "}
            {item.ownerName || "Unassigned · Head Coach review"}
          </p>
        </div>
        <div className="trainerize-message-date">
          <span className="meta-label">
            {item.messageAt
              ? "Trainerize message time"
              : "Receiver received time · provider time unavailable"}
          </span>
          <time dateTime={item.messageAt ?? item.receivedAt}>
            {formatDateTime(
              item.messageAt ?? item.receivedAt,
              "Time unavailable"
            )}
          </time>
        </div>
      </header>
      <div
        className="trainerize-message-text"
        aria-label="Exact incoming plain text"
      >
        <MessageSquareText size={17} aria-hidden="true" />
        {/* React escapes this string. Never render message text as HTML/Markdown. */}
        <p>{item.text}</p>
      </div>
    </article>
  );
}

function RestrictedMessages({
  title,
  detail,
}: {
  title: string;
  detail: string;
}) {
  return (
    <section className="restricted-panel">
      <p className="eyebrow">PROTECTED INCOMING MESSAGES</p>
      <h2>{title}</h2>
      <p>{detail}</p>
    </section>
  );
}
