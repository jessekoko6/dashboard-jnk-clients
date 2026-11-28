import type { Express, Request, Response } from "express";
import { cronAuthorized, trainerizeWebhookAuthorized, webhookAuthorized } from "../shared/guards";
import { secretsMatch } from "../shared/guards";
import { upsertUser } from "./context";
import { db, pingDatabase } from "./db";
import { env, googleConfigured } from "./env";
import { acceptMissedCheckIn, isJobName, runJob, storeTrainerizeMessage } from "./jobs";
import { clients } from "./schema";
import { clearOauthState, clearSession, consumeOauthState, headerMap, issueOauthState, writeSession } from "./session";

function googleStartUrl(state: string): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.googleClientId ?? "");
  url.searchParams.set("redirect_uri", `${env.appUrl}/api/auth/google/callback`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

async function googleProfile(code: string) {
  const body = new URLSearchParams({
    code,
    client_id: env.googleClientId ?? "",
    client_secret: env.googleClientSecret ?? "",
    redirect_uri: `${env.appUrl}/api/auth/google/callback`,
    grant_type: "authorization_code",
  });
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!tokenResponse.ok) throw new Error("Google did not accept the sign-in code");
  const token = (await tokenResponse.json()) as { access_token?: string };
  const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${token.access_token ?? ""}` },
  });
  if (!profileResponse.ok) throw new Error("Google did not return a profile");
  return (await profileResponse.json()) as { sub?: string; email?: string; name?: string; picture?: string; email_verified?: boolean };
}

export function mountRoutes(app: Express) {
  app.get("/api/health", async (_req, res) => {
    try {
      await pingDatabase();
      res.json({
        ok: true,
        service: "jnkcare",
        db: "up",
        scheduler: env.schedulerEnabled ? "inprocess" : "external",
      });
    } catch {
      res.status(503).json({ ok: false, service: "jnkcare", db: "down" });
    }
  });

  app.get("/api/auth/google", (req, res) => {
    if (!googleConfigured) {
      res.status(503).json({ error: "Google sign-in is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET." });
      return;
    }
    const state = issueOauthState(res);
    res.redirect(googleStartUrl(state));
  });

  app.get("/api/auth/google/callback", async (req, res) => {
    try {
      const state = typeof req.query.state === "string" ? req.query.state : undefined;
      const code = typeof req.query.code === "string" ? req.query.code : undefined;
      if (!consumeOauthState(req.headers.cookie, state) || !code) {
        res.redirect("/?auth=state");
        return;
      }
      clearOauthState(res);
      const profile = await googleProfile(code);
      if (!profile.sub || !profile.email || profile.email_verified === false) {
        res.redirect("/?auth=email");
        return;
      }
      await upsertUser({ openId: profile.sub, email: profile.email, name: profile.name ?? null, avatarUrl: profile.picture ?? null });
      writeSession(res, profile.sub);
      res.redirect("/");
    } catch (error) {
      console.error(error);
      res.redirect("/?auth=failed");
    }
  });

  app.post("/api/auth/logout", (_req, res) => {
    clearSession(res);
    res.json({ ok: true });
  });

  app.post("/api/auth/dev-login", async (req, res) => {
    if (!env.authDevLogin) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    if (!email.includes("@")) {
      res.status(400).json({ error: "Enter a real email address." });
      return;
    }
    const openId = `dev:${email.toLowerCase()}`;
    await upsertUser({ openId, email, name: email });
    writeSession(res, openId);
    res.json({ ok: true });
  });

  app.post("/api/integrations/ghl/verify", (req, res) => {
    if (!webhookAuthorized(headerMap(req.headers), env.webhookSecret)) {
      res.status(401).json({ ok: false });
      return;
    }
    res.json({ ok: true, service: "jnkcare" });
  });

  app.post("/api/integrations/ghl/branch-missed", async (req, res) => {
    if (!webhookAuthorized(headerMap(req.headers), env.webhookSecret)) {
      res.status(401).json({ ok: false });
      return;
    }
    const body = req.body ?? {};
    const contactId = typeof body.contactId === "string" ? body.contactId : "";
    if (!contactId) {
      res.status(400).json({ ok: false, reason: "missing-contact-id" });
      return;
    }
    const result = await acceptMissedCheckIn({
      contactId,
      occurredAt: typeof body.occurredAt === "string" ? body.occurredAt : undefined,
      eventId: typeof body.eventId === "string" ? body.eventId : undefined,
      cycleId: typeof body.cycleId === "string" ? body.cycleId : undefined,
      openedAt: typeof body.openedAt === "string" ? body.openedAt : undefined,
      dueAt: typeof body.dueAt === "string" ? body.dueAt : undefined,
    });
    res.status(result.accepted ? 200 : 202).json(result);
  });

  app.post("/api/integrations/trainerize/messages", async (req, res) => {
    const headers = headerMap(req.headers);
    if (!trainerizeWebhookAuthorized(headers, { trainerize: env.trainerizeWebhookSecret, fallback: env.webhookSecret })) {
      res.status(401).json({ ok: false });
      return;
    }
    const data = req.body?.data ?? req.body ?? {};
    const messageId = String(data.messageID ?? data.messageId ?? "");
    if (!messageId) {
      res.status(400).json({ ok: false, reason: "missing-message-id" });
      return;
    }
    const fromUser = data.fromUser && typeof data.fromUser === "object" ? data.fromUser : {};
    const result = await storeTrainerizeMessage({
      messageId,
      threadId: data.threadID ? String(data.threadID) : data.threadId ? String(data.threadId) : null,
      userId: data.userID ? String(data.userID) : data.userId ? String(data.userId) : null,
      body: typeof data.body === "string" ? data.body : typeof data.messageExcerpt === "string" ? data.messageExcerpt : null,
      fromName: [fromUser.firstName, fromUser.lastName].filter(Boolean).join(" ") || null,
      receivedAt: new Date().toISOString(),
      raw: req.body,
    });
    res.json({ ok: true, ...result });
  });

  app.get("/api/integrations/csm/export", async (req, res) => {
    if (!env.csmExportEnabled) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (!secretsMatch(headerMap(req.headers)["x-jnk-export-key"], env.csmExportKey)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const rows = await db.select().from(clients);
    res.json({
      exportedAt: new Date().toISOString(),
      clients: rows.map((row) => ({
        id: row.id,
        name: `${row.firstName} ${row.lastName}`.trim(),
        email: row.email,
        status: row.status,
        coachName: row.coachName,
        riskLevel: row.riskLevel,
        riskSummary: row.riskSummary,
        startedOn: row.startedOn,
        endsOn: row.endsOn,
        lastCheckInAt: row.lastCheckInAt,
        lastActivityAt: row.lastActivityAt,
      })),
    });
  });

  app.post("/api/scheduled/:job", async (req: Request, res: Response) => {
    if (!cronAuthorized(headerMap(req.headers), env.cronSecret)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const job = req.params.job;
    if (!isJobName(job)) {
      res.status(404).json({ error: "Unknown job" });
      return;
    }
    const result = await runJob(job);
    res.status(result.status === "error" ? 500 : 200).json(result);
  });
}
