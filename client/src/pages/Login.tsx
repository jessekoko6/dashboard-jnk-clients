import { useAuth } from "@/_core/hooks/useAuth";
import { startGoogleLogin } from "@/const";
import { FormEvent, useEffect, useState } from "react";
import { useLocation } from "wouter";

type PublicAuthConfig = {
  googleConfigured: boolean;
  passcodeConfigured: boolean;
};

async function loadPublicAuthConfig(): Promise<PublicAuthConfig> {
  const response = await fetch("/api/platform/config.js", { cache: "no-store" });
  const text = await response.text();
  const json = text.replace(/^window\.__JNK_CONFIG__=/, "").replace(/;?\s*$/, "");
  const parsed = JSON.parse(json) as Partial<PublicAuthConfig>;
  return {
    googleConfigured: Boolean(parsed.googleConfigured),
    passcodeConfigured: parsed.passcodeConfigured !== false,
  };
}

export default function LoginPage() {
  const [, setLocation] = useLocation();
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [config, setConfig] = useState<PublicAuthConfig>({
    googleConfigured: false,
    passcodeConfigured: true,
  });
  const auth = useAuth();

  useEffect(() => {
    document.title = "Sign in · JNK Client Care";
  }, []);

  useEffect(() => {
    void loadPublicAuthConfig()
      .then(setConfig)
      .catch(() => {
        setConfig({ googleConfigured: false, passcodeConfigured: true });
      });
  }, []);

  useEffect(() => {
    if (!auth.loading && auth.isAuthenticated) setLocation("/");
  }, [auth.isAuthenticated, auth.loading, setLocation]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    setPending(true);
    try {
      const response = await fetch("/api/auth/passcode", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      if (response.ok) {
        setLocation("/");
        window.location.assign("/");
        return;
      }
      if (response.status === 429) {
        setError("Too many attempts. Wait a few minutes and try again.");
      } else if (response.status === 503) {
        setError("Team passcode sign-in is not available yet.");
      } else {
        setError("That passcode is not correct.");
      }
    } catch {
      setError("Could not reach the dashboard. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="login-page">
      <main className="login-card">
        <p className="eyebrow">JNK / CLIENT CARE</p>
        <h1>Sign in</h1>
        <p className="login-lead">
          Enter the team passcode to open the client care desk on this phone.
        </p>

        {config.passcodeConfigured ? (
          <form className="login-form" onSubmit={event => void onSubmit(event)}>
            <label htmlFor="team-passcode">Team passcode</label>
            <input
              id="team-passcode"
              name="passcode"
              type="password"
              inputMode="text"
              autoComplete="current-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={passcode}
              onChange={event => setPasscode(event.target.value)}
              disabled={pending}
              required
            />
            {error ? (
              <p className="login-error" role="alert">
                {error}
              </p>
            ) : null}
            <button className="button button-primary button-full" type="submit" disabled={pending || !passcode}>
              {pending ? "Signing in…" : "Sign In"}
            </button>
          </form>
        ) : (
          <p className="login-error" role="status">
            Team passcode sign-in is not configured.
          </p>
        )}

        {config.googleConfigured ? (
          <div className="login-fallback">
            <p>Or use Google if that account is already set up.</p>
            <button className="button button-secondary button-full" type="button" onClick={startGoogleLogin}>
              Continue with Google
            </button>
          </div>
        ) : null}
      </main>
    </div>
  );
}
