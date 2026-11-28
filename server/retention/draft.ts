import { z } from "zod";
import { invokeLLM, listLLMModels } from "../_core/llm";
import type { LiveAccess } from "./access";
import { getLiveCaseDetail } from "./service";

const MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";
const draftSchema = z.object({
  draft: z.string().trim().min(20).max(700),
  action: z.string().trim().min(10).max(300),
}).strict();

function rulesFallback(detail: Awaited<ReturnType<typeof getLiveCaseDetail>>) {
  const signal = detail.evidence.slice(0, 2).map(item => item.summary).join(" ");
  return {
    draft: `Hi [Client first name], I wanted to check in based on the documented check-in history. If it would be helpful, we can find one supportive next step that works for you.`,
    action: `${detail.recommendedAction} ${signal ? "Review the documented evidence before using any message." : ""}`.trim().slice(0, 300),
    source: "rules-based provisional draft — coach review required",
  };
}

/** Explicit staff action only. No output is persisted or sent. */
export async function generateCoachDraft(access: LiveAccess, caseId: string): Promise<{ draft: string; action: string; source: string }> {
  const detail = await getLiveCaseDetail(access, caseId);
  const fallback = rulesFallback(detail);
  try {
    const catalog = await listLLMModels();
    if (catalog.data.length > 0 && !catalog.data.some(model => model.id === MODEL)) return fallback;
    const facts = {
      riskLevel: detail.riskLevel,
      caseStatus: detail.status,
      reason: detail.reason,
      recommendedAction: detail.recommendedAction,
      barrier: detail.barrier === "Unknown" ? "Unknown/insufficient evidence" : detail.barrier,
      confirmedIntent: detail.confirmedIntent,
      requestedSpace: Boolean(detail.requestedSpace),
      evidence: detail.evidence.slice(0, 6).map(item => ({ date: item.date, type: item.type, summary: item.summary, confirmed: Boolean(item.confirmed) })),
    };
    const response = await invokeLLM({
      model: MODEL,
      reasoning: { effort: "low" },
      maxCompletionTokens: 360,
      messages: [
        {
          role: "system",
          content: "Write a short, supportive, coach-reviewed draft. Use only supplied structured facts. Do not invent personal context, barriers, promises, discounts, health advice, urgency, or a claim that a message was sent. If facts are insufficient, say so gently. Never include a client name; use [Client first name].",
        },
        { role: "user", content: JSON.stringify(facts) },
      ],
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "coach_review_draft",
          strict: true,
          schema: {
            type: "object",
            properties: {
              draft: { type: "string" },
              action: { type: "string" },
            },
            required: ["draft", "action"],
            additionalProperties: false,
          },
        },
      },
    });
    const content = response.choices[0]?.message.content;
    if (typeof content !== "string" || !content.trim()) return fallback;
    const parsed = draftSchema.safeParse(JSON.parse(content));
    if (!parsed.success) return fallback;
    return { ...parsed.data, source: "AI-assisted provisional draft — coach review required; not sent or saved" };
  } catch {
    return fallback;
  }
}
