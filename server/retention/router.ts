import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { CASE_STATUSES, INTERVENTION_KINDS } from "@shared/retention";
import {
  retentionMemberships,
  retentionSourceOwnerMappings,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { requireHeadCoach, requireLiveStaff, resolveLiveAccess } from "./access";
import { getDemoDashboard, getDemoDetail, getDemoDraft } from "./demo";
import { generateCoachDraft } from "./draft";
import { syncTrainerizeReadOnly } from "../integrations/trainerize";
import {
  addLiveIntervention,
  assertGhlSourceOwnerForMembership,
  getLiveCaseDetail,
  getLiveDashboard,
  publicAccessInfo,
  syncGhlReadOnly,
  updateLiveCase,
} from "./service";
import {
  demoCheckinInsights,
  getLiveCheckinInsights,
  syncCheckinInsights,
} from "./checkinInsights";
import { provisionWebhookKey, revokeWebhookKey, webhookKeyStatus } from "./webhookKeys";
import {
  trainerizeMessageSetup,
  importTrainerizeMessageKey,
  revokeTrainerizeMessageKey,
  getTrainerizeMessageInbox,
} from "./trainerizeMessages";
import { isTrainerizeMessageKeyToken, requireTrainerizeMessageHeadCoach } from "./trainerizeMessageKeys";
import { addPulseNote, getPulseClientForMode, getPulseForMode } from "./pulse";
import { testZoomConnection } from "../integrations/zoomClient";
import { runCheckinMonitor } from "./monitor";
import { syncZoomAttendance } from "./zoomSync";
import { probeTrainerizeData } from "../integrations/trainerizeProbe";

const id = z.string().trim().min(1).max(80);
const mode = z.enum(["demo", "live"]);
const status = z.enum(CASE_STATUSES);
const optionalIso = z.string().datetime({ offset: true }).nullable().optional();
const insightWindowDays = z.union([z.literal(30), z.literal(90), z.literal(180)]);
const trainerizeMessageKeyInput = z.object({
  token: z.custom<string>(isTrainerizeMessageKeyToken, { message: "Invalid receiver key." }),
}).strict().catch(() => {
  // Never surface Zod issues, which can echo attacker-controlled object keys.
  throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid receiver key input." });
});

async function requireDatabase() {
  const db = await getDb();
  if (!db) throw new Error("Database is unavailable");
  return db;
}

export const retentionRouter = router({
  dashboard: publicProcedure
    .input(z.object({ mode, view: z.enum(["head", "coach"]).optional(), coachId: id.optional() }).strict())
    .query(async ({ ctx, input }) => {
      if (input.mode === "demo") return getDemoDashboard({ view: input.view, coachId: input.coachId });
      const access = await requireLiveStaff(ctx.user);
      return getLiveDashboard(access, { view: input.view, coachId: input.coachId });
    }),

  detail: publicProcedure
    .input(z.object({ mode, id }).strict())
    .query(async ({ ctx, input }) => {
      if (input.mode === "demo") {
        const detail = getDemoDetail(input.id);
        if (!detail) throw new Error("Fictional demo case not found.");
        return detail;
      }
      return getLiveCaseDetail(await requireLiveStaff(ctx.user), input.id);
    }),

  access: protectedProcedure.query(async ({ ctx }) => publicAccessInfo(await resolveLiveAccess(ctx.user))),

  updateCase: protectedProcedure
    .input(z.object({
      id,
      status,
      followUpDue: optionalIso,
      barrier: z.string().trim().max(500).optional(),
      confirmedIntent: z.string().trim().max(2000).nullable().optional(),
      requestedSpace: z.boolean().optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => updateLiveCase(await requireLiveStaff(ctx.user), input)),

  addIntervention: protectedProcedure
    .input(z.object({
      caseId: id,
      kind: z.enum(INTERVENTION_KINDS),
      note: z.string().trim().min(1).max(4000),
      outcome: z.enum(["response", "resolved", "requested_space", "false_positive", "cancelled", "renewed", "reengaged"]).optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => addLiveIntervention(await requireLiveStaff(ctx.user), input)),

  generateDraft: publicProcedure
    .input(z.object({ mode, caseId: id }).strict())
    .mutation(async ({ ctx, input }) => {
      if (input.mode === "demo") {
        const result = getDemoDraft(input.caseId);
        if (!result) throw new Error("Fictional demo case not found.");
        return result;
      }
      return generateCoachDraft(await requireLiveStaff(ctx.user), input.caseId);
    }),

  insights: publicProcedure
    .input(
      z
        .object({ mode, windowDays: insightWindowDays.optional() })
        .strict()
    )
    .query(async ({ ctx, input }) => {
      const windowDays = input.windowDays ?? 30;
      if (input.mode === "demo") return demoCheckinInsights(windowDays);
      // Attribution, excerpts, and owner-level counts are intentionally only
      // materialized after this server-side Head Coach authorization check.
      await requireHeadCoach(ctx.user);
      return getLiveCheckinInsights(windowDays);
    }),

  syncCheckinInsights: protectedProcedure
    .input(z.object({ windowDays: insightWindowDays.optional() }).strict())
    .mutation(async ({ ctx, input }) => {
      await requireHeadCoach(ctx.user);
      return syncCheckinInsights(input.windowDays ?? 180);
    }),

  team: protectedProcedure.query(async ({ ctx }) => {
    await requireHeadCoach(ctx.user);
    const db = await requireDatabase();
    const members = await db.select().from(retentionMemberships);
    return members.map(member => ({
      id: member.id,
      email: member.email,
      name: member.name,
      role: member.role,
      coachId: member.coachId,
      approvedAt: member.approvedAt?.toISOString() ?? null,
      attached: Boolean(member.userId),
    }));
  }),

  sourceOwners: protectedProcedure.query(async ({ ctx }) => {
    await requireHeadCoach(ctx.user);
    const db = await requireDatabase();
    const mappings = await db
      .select()
      .from(retentionSourceOwnerMappings)
      .where(eq(retentionSourceOwnerMappings.source, "ghl"));
    return mappings
      .filter(mapping => mapping.active)
      .map(mapping => ({
        coachId: mapping.coachId,
        label: mapping.sourceOwnerLabel,
      }));
  }),

  saveMember: protectedProcedure
    .input(z.object({
      email: z.string().trim().email().max(320).transform(value => value.toLowerCase()),
      name: z.string().trim().min(1).max(160),
      role: z.enum(["head_coach", "coach"]),
      coachId: z.string().trim().min(1).max(128).optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      await requireHeadCoach(ctx.user);
      if (input.role === "coach" && !input.coachId) throw new Error("An approved coach ID is required for a coach membership.");
      const db = await requireDatabase();
      if (input.role === "coach" && input.coachId) {
        await assertGhlSourceOwnerForMembership(db, input.coachId);
      }
      const existing = await db.select().from(retentionMemberships).where(eq(retentionMemberships.email, input.email)).limit(1);
      const values = { name: input.name, role: input.role, coachId: input.coachId ?? null, approvedAt: new Date() } as const;
      if (existing[0]) {
        await db.update(retentionMemberships).set(values).where(eq(retentionMemberships.id, existing[0].id));
        return { id: existing[0].id, ...values, email: input.email };
      }
      const memberId = randomUUID();
      await db.insert(retentionMemberships).values({ id: memberId, email: input.email, ...values });
      return { id: memberId, ...values, email: input.email };
    }),

  syncTrainerize: protectedProcedure.mutation(async ({ ctx }) => {
    await requireHeadCoach(ctx.user);
    return syncTrainerizeReadOnly();
  }),

  syncGhl: protectedProcedure.mutation(async ({ ctx }) => {
    await requireHeadCoach(ctx.user);
    return syncGhlReadOnly();
  }),

  syncCheckins: protectedProcedure.mutation(async ({ ctx }) => {
    await requireHeadCoach(ctx.user);
    return runCheckinMonitor();
  }),

  syncZoom: protectedProcedure.mutation(async ({ ctx }) => {
    await requireHeadCoach(ctx.user);
    return syncZoomAttendance();
  }),

  trainerizeMessageSetup: protectedProcedure.query(async ({ ctx }) =>
    trainerizeMessageSetup(await requireHeadCoach(ctx.user))),
  importTrainerizeMessageKey: protectedProcedure
    .use(async ({ ctx, next }) => {
      const messageKeyAccess = await requireHeadCoach(ctx.user);
      requireTrainerizeMessageHeadCoach(messageKeyAccess);
      return next({ ctx: { ...ctx, messageKeyAccess } });
    })
    .input(trainerizeMessageKeyInput)
    .mutation(({ ctx, input }) => importTrainerizeMessageKey(ctx.messageKeyAccess, input.token)),
  revokeTrainerizeMessageKey: protectedProcedure
    .input(z.object({ keyId: id }).strict())
    .mutation(async ({ ctx, input }) => {
      await revokeTrainerizeMessageKey(await requireHeadCoach(ctx.user), input.keyId);
      return { revoked: true };
    }),
  trainerizeMessageInbox: protectedProcedure
    .input(z.object({ cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(25).optional() }).strict())
    .query(async ({ ctx, input }) =>
      getTrainerizeMessageInbox(await requireHeadCoach(ctx.user), input)),

  provisionWebhookKey: protectedProcedure.mutation(async ({ ctx }) => provisionWebhookKey(await requireHeadCoach(ctx.user))),
  revokeWebhookKey: protectedProcedure.input(z.object({ keyId: id }).strict()).mutation(async ({ ctx, input }) => {
    await revokeWebhookKey(await requireHeadCoach(ctx.user), input.keyId);
    return { revoked: true };
  }),
  webhookKeyStatus: protectedProcedure.query(async ({ ctx }) => {
    await requireHeadCoach(ctx.user);
    return webhookKeyStatus();
  }),

  pulse: publicProcedure
    .input(z.object({ mode, view: z.enum(["head", "coach"]).optional(), coachId: id.optional() }).strict())
    .query(async ({ ctx, input }) => {
      if (input.mode === "demo") return getPulseForMode(null, input);
      return getPulseForMode(await requireLiveStaff(ctx.user), input);
    }),

  pulseClient: publicProcedure
    .input(z.object({
      mode,
      clientId: id,
      view: z.enum(["head", "coach"]).optional(),
      coachId: id.optional(),
    }).strict())
    .query(async ({ ctx, input }) => {
      if (input.mode === "demo") return getPulseClientForMode(null, input);
      return getPulseClientForMode(await requireLiveStaff(ctx.user), input);
    }),

  addPulseNote: protectedProcedure
    .input(z.object({
      clientId: id,
      note: z.string().trim().min(1).max(500),
      followUpDue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const followUpDue = input.followUpDue ? new Date(`${input.followUpDue}T12:00:00.000Z`) : null;
      if (followUpDue && followUpDue.toISOString().slice(0, 10) !== input.followUpDue) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Follow-up date is not valid." });
      }
      return addPulseNote(await requireLiveStaff(ctx.user), {
        clientId: input.clientId,
        note: input.note,
        followUpDue,
      });
    }),

  testZoomConnection: protectedProcedure.mutation(async ({ ctx }) => {
    await requireHeadCoach(ctx.user);
    return testZoomConnection();
  }),

  testTrainerizeData: protectedProcedure
    .input(z.object({ client: z.string().trim().min(3).max(320) }).strict())
    .mutation(async ({ ctx, input }) => {
      await requireHeadCoach(ctx.user);
      return probeTrainerizeData(input.client);
    }),
});
