import { initTRPC, TRPCError } from "@trpc/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { normalizeEmail } from "../shared/access";
import type { Context } from "./context";
import { db } from "./db";
import { env, googleConfigured } from "./env";
import { draftForClient, isJobName, markCurrentCheckIn, runJob } from "./jobs";
import { cases, clients, cycles, drafts, insights, memberships, messages, syncRuns, tasks } from "./schema";

const t = initTRPC.context<Context>().create();

const coach = t.procedure.use(({ ctx, next }) => {
  if (!ctx.user || !ctx.allowed || !ctx.role) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in with a coaching account." });
  }
  return next({ ctx: { ...ctx, user: ctx.user, role: ctx.role } });
});

const head = coach.use(({ ctx, next }) => {
  if (ctx.role !== "head_coach") throw new TRPCError({ code: "FORBIDDEN", message: "Head coaches only." });
  return next({ ctx });
});

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  return Number.isFinite(value.getTime()) ? value.toISOString() : null;
}

function clientName(client: { firstName: string; lastName: string; email: string | null }) {
  const name = `${client.firstName} ${client.lastName}`.trim();
  return name || client.email || "Unnamed client";
}

async function requireClient(id: number) {
  const client = (await db.select().from(clients).where(eq(clients.id, id)).limit(1))[0];
  if (!client) throw new TRPCError({ code: "NOT_FOUND", message: "Client not found" });
  return client;
}

export const appRouter = t.router({
  auth: t.router({
    me: t.procedure.query(({ ctx }) => ({
      user: ctx.user,
      allowed: ctx.allowed,
      role: ctx.role,
      devLogin: env.authDevLogin,
      googleConfigured,
    })),
  }),
  roster: t.router({
    summary: coach.query(async () => {
      const rows = await db.select().from(clients);
      const openTasks = await db.select().from(tasks).where(eq(tasks.status, "open"));
      const openCases = await db.select().from(cases).where(eq(cases.status, "open"));
      return {
        clients: rows.length,
        atRisk: rows.filter((row) => row.riskLevel === "at_risk").length,
        watch: rows.filter((row) => row.riskLevel === "watch").length,
        openTasks: openTasks.length,
        openCases: openCases.length,
      };
    }),
    list: coach.input(z.object({ q: z.string().optional(), risk: z.enum(["clear", "watch", "at_risk"]).optional() })).query(async ({ input }) => {
      const rows = await db.select().from(clients);
      const query = input.q?.trim().toLowerCase();
      return rows
        .filter((row) => !input.risk || row.riskLevel === input.risk)
        .filter((row) => {
          if (!query) return true;
          return `${row.firstName} ${row.lastName} ${row.email ?? ""} ${row.coachName ?? ""}`.toLowerCase().includes(query);
        })
        .sort((left, right) => {
          const rank = { at_risk: 0, watch: 1, clear: 2 };
          return rank[left.riskLevel] - rank[right.riskLevel] || clientName(left).localeCompare(clientName(right));
        })
        .map((row) => ({
          id: row.id,
          name: clientName(row),
          email: row.email,
          phone: row.phone,
          status: row.status,
          coachName: row.coachName,
          riskLevel: row.riskLevel,
          riskSummary: row.riskSummary,
          startedOn: row.startedOn,
          endsOn: row.endsOn,
          lastCheckInAt: iso(row.lastCheckInAt),
          lastActivityAt: iso(row.lastActivityAt),
          lastMessageAt: iso(row.lastMessageAt),
        }));
    }),
    runs: coach.query(async () => {
      const rows = await db.select().from(syncRuns).orderBy(desc(syncRuns.startedAt)).limit(30);
      return rows.map((row) => ({
        id: row.id,
        jobName: row.jobName,
        status: row.status,
        detail: row.detail,
        startedAt: iso(row.startedAt),
        finishedAt: iso(row.finishedAt),
      }));
    }),
    run: head.input(z.object({ job: z.string() })).mutation(async ({ input }) => {
      if (!isJobName(input.job)) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown job" });
      return runJob(input.job);
    }),
  }),
  clients: t.router({
    byId: coach.input(z.object({ id: z.number() })).query(async ({ input }) => {
      const client = await requireClient(input.id);
      const cycleRows = await db.select().from(cycles).where(eq(cycles.clientId, client.id)).orderBy(desc(cycles.cycleDate)).limit(8);
      const insightRows = await db.select().from(insights).where(eq(insights.clientId, client.id)).orderBy(desc(insights.createdAt)).limit(6);
      const draftRows = await db.select().from(drafts).where(eq(drafts.clientId, client.id)).orderBy(desc(drafts.createdAt)).limit(6);
      const messageRows = await db.select().from(messages).where(eq(messages.clientId, client.id)).orderBy(desc(messages.receivedAt)).limit(12);
      return {
        id: client.id,
        name: clientName(client),
        firstName: client.firstName,
        email: client.email,
        phone: client.phone,
        status: client.status,
        coachName: client.coachName,
        riskLevel: client.riskLevel,
        riskSummary: client.riskSummary,
        startedOn: client.startedOn,
        endsOn: client.endsOn,
        ghlContactId: client.ghlContactId,
        trainerizeUserId: client.trainerizeUserId,
        cycles: cycleRows.map((row) => ({
          id: row.id,
          cycleDate: typeof row.cycleDate === "string" ? row.cycleDate.slice(0, 10) : iso(row.cycleDate)?.slice(0, 10) ?? null,
          status: row.status,
          source: row.source,
          openedAt: iso(row.openedAt),
          dueAt: iso(row.dueAt),
        })),
        insights: insightRows.map((row) => ({
          id: row.id,
          body: row.body,
          degraded: Boolean(row.degraded),
          createdAt: iso(row.createdAt),
        })),
        drafts: draftRows.map((row) => ({
          id: row.id,
          body: row.body,
          status: row.status,
          degraded: Boolean(row.degraded),
          createdAt: iso(row.createdAt),
        })),
        messages: messageRows.map((row) => ({
          id: row.id,
          body: row.body,
          fromName: row.fromName,
          receivedAt: iso(row.receivedAt),
        })),
      };
    }),
    markCheckIn: coach.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
      await markCurrentCheckIn(input.id);
      return { ok: true };
    }),
    draft: coach.input(z.object({ id: z.number() })).mutation(async ({ ctx, input }) => {
      return draftForClient(input.id, ctx.user.email);
    }),
  }),
  drafts: t.router({
    update: coach.input(z.object({ id: z.number(), body: z.string().min(1).max(4000), status: z.enum(["draft", "copied", "discarded"]) })).mutation(async ({ input }) => {
      await db.update(drafts).set({ body: input.body, status: input.status }).where(eq(drafts.id, input.id));
      return { ok: true };
    }),
  }),
  cases: t.router({
    list: coach.input(z.object({ status: z.enum(["open", "watching", "resolved"]).optional() })).query(async ({ input }) => {
      const rows = await db.select().from(cases).orderBy(desc(cases.openedAt)).limit(200);
      const roster = await db.select().from(clients);
      const names = new Map(roster.map((client) => [client.id, clientName(client)]));
      return rows
        .filter((row) => !input.status || row.status === input.status)
        .map((row) => ({
          id: row.id,
          clientId: row.clientId,
          clientName: names.get(row.clientId) ?? "Client",
          status: row.status,
          severity: row.severity,
          reason: row.reason,
          openedAt: iso(row.openedAt),
          resolvedAt: iso(row.resolvedAt),
        }));
    }),
    resolve: coach.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
      await db.update(cases).set({ status: "resolved", resolvedAt: new Date() }).where(eq(cases.id, input.id));
      return { ok: true };
    }),
  }),
  tasks: t.router({
    list: coach.query(async () => {
      const rows = await db.select().from(tasks).orderBy(desc(tasks.createdAt)).limit(200);
      const roster = await db.select().from(clients);
      const names = new Map(roster.map((client) => [client.id, clientName(client)]));
      return rows.map((row) => ({
        id: row.id,
        clientId: row.clientId,
        clientName: names.get(row.clientId) ?? "Client",
        title: row.title,
        notes: row.notes,
        status: row.status,
        dueAt: iso(row.dueAt),
        assigneeEmail: row.assigneeEmail,
      }));
    }),
    complete: coach.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
      await db.update(tasks).set({ status: "done" }).where(eq(tasks.id, input.id));
      return { ok: true };
    }),
    snooze: coach.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
      await db.update(tasks).set({ status: "snoozed", dueAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000) }).where(eq(tasks.id, input.id));
      return { ok: true };
    }),
    create: coach.input(z.object({ clientId: z.number(), title: z.string().min(2).max(255), notes: z.string().max(4000).optional() })).mutation(async ({ ctx, input }) => {
      await requireClient(input.clientId);
      await db.insert(tasks).values({
        clientId: input.clientId,
        title: input.title,
        notes: input.notes ?? null,
        assigneeEmail: ctx.user.email,
        dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        status: "open",
      });
      return { ok: true };
    }),
  }),
  team: t.router({
    list: head.query(async () => {
      const rows = await db.select().from(memberships);
      return rows.map((row) => ({ email: row.email, role: row.role, active: Boolean(row.active) }));
    }),
    add: head.input(z.object({ email: z.string().email(), role: z.enum(["coach", "head_coach"]) })).mutation(async ({ input }) => {
      const email = normalizeEmail(input.email);
      await db.insert(memberships).values({ email, role: input.role, active: 1 }).onDuplicateKeyUpdate({
        set: { role: input.role, active: 1 },
      });
      return { ok: true };
    }),
    setActive: head.input(z.object({ email: z.string().email(), active: z.boolean() })).mutation(async ({ input }) => {
      await db.update(memberships).set({ active: input.active ? 1 : 0 }).where(eq(memberships.email, normalizeEmail(input.email)));
      return { ok: true };
    }),
  }),
});

export type AppRouter = typeof appRouter;
