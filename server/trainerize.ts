import { env } from "./env";

let authMode: "basic" | "raw" | "trau" | null = null;

function authHeaders(mode: "basic" | "raw" | "trau"): Record<string, string> {
  const token = env.trainerizeToken ?? "";
  const group = env.trainerizeGroupId ?? "";
  if (mode === "basic") {
    return { Authorization: `Basic ${Buffer.from(`${group}:${token}`).toString("base64")}` };
  }
  if (mode === "trau") return { Authorization: token.startsWith("TRAUV1 ") ? token : `TRAUV1 ${token}` };
  return { Authorization: token };
}

export async function trainerize(path: string, body: Record<string, unknown>) {
  if (!env.trainerizeToken) throw new Error("TRAINERIZE_API_TOKEN is not set");
  const modes = authMode ? [authMode] : (["basic", "raw", "trau"] as const);
  let lastError = "Trainerize request failed";
  for (const mode of modes) {
    const response = await fetch(`https://api.trainerize.com/v03${path}`, {
      method: "POST",
      headers: {
        ...authHeaders(mode),
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (response.status === 401 || response.status === 403) {
      lastError = `Trainerize ${response.status}`;
      authMode = null;
      continue;
    }
    if (!response.ok) throw new Error(`Trainerize ${response.status}: ${text.slice(0, 280)}`);
    authMode = mode;
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }
  throw new Error(lastError);
}

export async function listTrainerizeUsers(): Promise<Array<{ id: string; email: string; name: string }>> {
  const data = await trainerize("/user/getList", { view: "activated", sort: "name", start: 0, count: 200 });
  const users = Array.isArray(data.users) ? data.users : [];
  return users
    .map((user) => {
      const record = user as Record<string, unknown>;
      const id = String(record.id ?? record.userID ?? record.userId ?? "");
      const email = String(record.email ?? "").trim().toLowerCase();
      const name = String(record.name ?? `${record.firstName ?? ""} ${record.lastName ?? ""}`).trim();
      return { id, email, name };
    })
    .filter((user) => user.id);
}

function objectRows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

export async function recentWorkouts(userId: string, startDate: string, endDate: string) {
  const data = await trainerize("/calendar/getList", { userID: userId, startDate, endDate });
  const items = [
    ...objectRows(data.calendar),
    ...objectRows(data.workouts),
    ...objectRows(data.dailyWorkouts),
  ];
  const done = items.filter((item) => {
    const type = String(item.type ?? item.itemType ?? "workout").toLowerCase();
    const status = String(item.status ?? "").toLowerCase();
    const isWorkout = type.includes("workout") || "workoutID" in item || "dailyWorkoutID" in item;
    const skipped = status.includes("skip") || status === "scheduled";
    return isWorkout && !skipped;
  });
  const dates = done
    .map((item) => String(item.date ?? item.startDate ?? item.completedDate ?? ""))
    .filter(Boolean)
    .sort();
  return { count: done.length, last: dates.at(-1) ?? null, raw: data };
}

export async function recentThreads(userId: string) {
  const data = await trainerize("/message/getThreads", { userID: userId, start: 0, count: 10 });
  return objectRows(data.threads ?? data.items ?? data.messages);
}
