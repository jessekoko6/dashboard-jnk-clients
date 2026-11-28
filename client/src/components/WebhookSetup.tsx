import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { errorText, formatDateTime } from "@/lib/retention-format";
import { InlineWarning } from "@/components/retention-primitives";
import { Copy, KeyRound, LoaderCircle, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

/** Render only for the live Head Coach workspace; all procedures also enforce that role. */
export function WebhookSetup() {
  const [oneTimeToken, setOneTimeToken] = useState<string | null>(null);
  const status = trpc.retention.webhookKeyStatus.useQuery(undefined, { retry: false });
  const provision = trpc.retention.provisionWebhookKey.useMutation({
    onSuccess: result => {
      setOneTimeToken(result.token);
      void status.refetch();
      toast.success("Integration key generated. It is available only in this screen until dismissed.");
    },
    onError: error => toast.error(errorText(error, "The integration key could not be generated.")),
  });
  const revoke = trpc.retention.revokeWebhookKey.useMutation({
    onSuccess: () => {
      setOneTimeToken(null);
      void status.refetch();
      toast.success("Integration key revoked. Events using it will now be rejected.");
    },
    onError: error => toast.error(errorText(error, "The integration key could not be revoked.")),
  });

  async function copyKey() {
    if (!oneTimeToken) return;
    try {
      await navigator.clipboard.writeText(oneTimeToken);
      toast.success("Key copied. Paste it only into the authorized GHL webhook header.");
    } catch {
      toast.error("Clipboard access was blocked. Use the masked field to select and copy the key securely.");
    }
  }

  return (
    <section className="settings-section">
      <div className="section-heading">
        <div><p className="eyebrow">GHL EVENT CONNECTION</p><h2>Authenticate check-in history.</h2></div>
        <KeyRound size={19} aria-hidden="true" />
      </div>
      <p className="section-lede">Use the published website address followed by <code>/api/integrations/ghl/events</code>. Add an <code>Authorization</code> header with <code>Bearer </code> followed by this integration key. A generated key alone does not enable or verify a GHL workflow.</p>
      {status.isLoading ? <p>Checking key configuration…</p> : status.isError ? (
        <InlineWarning>{errorText(status.error, "Key configuration could not be checked.")}</InlineWarning>
      ) : (
        <div className="settings-access-note">
          <ShieldCheck size={20} aria-hidden="true" />
          <div>
            <strong>{status.data?.managedKeyConfigured || status.data?.envConfigured ? "Receiver authentication configured" : "Receiver authentication awaiting setup"}</strong>
            <span>{status.data?.lastUsedAt ? `Last authenticated key use: ${formatDateTime(status.data.lastUsedAt)}. Check source health separately for accepted events.` : "No authenticated use of an application-managed key recorded yet."}</span>
          </div>
        </div>
      )}
      {oneTimeToken ? (
        <div className="page-stack" style={{ marginTop: "1rem" }}>
          <InlineWarning>This key is shown once and is held only in this page’s memory. Do not put it in chat, notes, source code, or a public link. Dismissing or leaving this page removes your copy. If it is lost, revoke it deliberately and generate a new key.</InlineWarning>
          <label>One-time GHL integration key<input type="password" readOnly autoComplete="off" value={oneTimeToken} aria-label="One-time integration key" style={{ display: "block", width: "100%", marginTop: ".5rem", padding: ".75rem", border: "1px solid var(--border)", borderRadius: ".5rem" }} /></label>
          <div style={{ display: "flex", flexWrap: "wrap", gap: ".75rem" }}>
            <button className="button button-secondary" onClick={() => void copyKey()}><Copy size={16} />Copy key</button>
            <button className="button button-secondary" onClick={() => setOneTimeToken(null)}>Dismiss this one-time copy</button>
          </div>
        </div>
      ) : !status.isLoading && !status.isError && !status.data?.managedKeyConfigured && !status.data?.envConfigured ? (
        <button className="button button-secondary" disabled={provision.isPending} onClick={() => provision.mutate()} style={{ marginTop: "1rem" }}>{provision.isPending ? <LoaderCircle size={16} className="animate-spin" /> : <KeyRound size={16} />}Generate integration key</button>
      ) : null}
      {status.data?.keyId ? (
        <button className="button button-secondary" disabled={revoke.isPending} style={{ marginTop: "1rem" }} onClick={() => {
          if (window.confirm("Revoke this GHL integration key? Existing workflows using it will stop delivering events until a replacement is configured.")) revoke.mutate({ keyId: status.data!.keyId! });
        }}>Revoke active integration key</button>
      ) : null}
      <p className="table-footnote" style={{ marginTop: "1rem" }}>Existing GHL client reminders stay unchanged. This connection records history only; it never sends client messages.</p>
    </section>
  );
}
