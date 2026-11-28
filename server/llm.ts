import { env } from "./env";

export type CoachText = { text: string; model: string | null; degraded: boolean };

export async function coachText(system: string, user: string, fallback: string): Promise<CoachText> {
  if (!env.openaiKey) {
    return { text: fallback, model: null, degraded: true };
  }
  try {
    const response = await fetch(`${env.openaiBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.openaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: env.openaiModel,
        temperature: 0.4,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!response.ok) {
      return { text: fallback, model: env.openaiModel, degraded: true };
    }
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = payload.choices?.[0]?.message?.content?.trim();
    if (!text) return { text: fallback, model: env.openaiModel, degraded: true };
    return { text, model: env.openaiModel, degraded: false };
  } catch {
    return { text: fallback, model: env.openaiModel, degraded: true };
  }
}
