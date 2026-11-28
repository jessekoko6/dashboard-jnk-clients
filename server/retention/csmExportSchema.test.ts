import { describe, expect, it } from "vitest";
import { buildCsmFeed, csmFeedSchema, CSM_REASON_TEXTS, CSM_SOURCE_NAMES, type CsmReadSnapshot } from "./csmExportContract";
import { createCsmFeedJsonSchema } from "./csmExportJsonSchema";

const now = new Date("2026-11-08T12:00:00Z");
const allowed: Record<string, (string | null)[]> = {
  GREEN: ["CASE_RESOLVED", "ISOLATED_SCHEDULED_MISS", "RECORDED_ENGAGEMENT", "BELOW_RISK_THRESHOLD", "DASHBOARD_REVIEW"],
  YELLOW: ["REPEATED_SCHEDULED_MISSES", "DASHBOARD_REVIEW"],
  RED: ["HEAD_COACH_REVIEW", "DASHBOARD_REVIEW"],
  "INSUFFICIENT DATA": ["SCHEDULE_OR_DATA_UNVERIFIED", "DASHBOARD_REVIEW"],
  null: [null],
};
function snapshot(): CsmReadSnapshot {
  return {
    clientRows: [{ clientId: "fictional-client", clientName: "Fictional Client", coachId: "ghl_unassigned_head_only", coachLabel: null, ownerKind: "missing", coachOrigin: "missing", caseId: "fictional-case", riskLevel: "GREEN", safeReasonCode: "BELOW_RISK_THRESHOLD", followUpDue: null, rosterImportedAt: null, caseUpdatedAt: null }],
    sourceRows: [], settings: { monitoringEnabled: null, monitoringStartedAt: null, weeklyEnabled: null, biweeklyEnabled: null, trackerImportedAt: null }, monitorRun: null,
  };
}
function fixture() { return buildCsmFeed(snapshot(), { now, limit: 100, nextCursor: null }); }
const pairs = ["GREEN", "YELLOW", "RED", "INSUFFICIENT DATA", null].flatMap(light => [...Object.keys(CSM_REASON_TEXTS), null].map(code => ({ light, code, valid: allowed[String(light)].includes(code) })));
function permutations<T>(items: T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) => permutations(items.filter((_, i) => i !== index)).map(rest => [item, ...rest]));
}

describe("CSM schema tightening", () => {
  it.each(pairs)("runtime accepts only matrix pair $light/$code ($valid)", ({ light, code, valid }) => {
    const value = fixture();
    value.clients[0].trafficLight = light as never;
    value.clients[0].riskReason = code === null ? null : { code, text: CSM_REASON_TEXTS[code as keyof typeof CSM_REASON_TEXTS] } as never;
    expect(csmFeedSchema.safeParse(value).success).toBe(valid);
  });
  it("matrix has exactly 12 permitted and 33 rejected pairs", () => {
    expect(pairs).toHaveLength(45); expect(pairs.filter(pair => pair.valid)).toHaveLength(12);
  });
  it.each(Array.from({ length: 9 }, (_, count) => ({ count })))("requires exactly four source entries, not $count", ({ count }) => {
    const value = fixture(); value.sources = Array.from({ length: count }, (_, index) => value.sources[index % 4]) as never;
    expect(csmFeedSchema.safeParse(value).success).toBe(count === 4);
  });
  it.each(permutations([0, 1, 2, 3]).map(order => ({ order, valid: order.every((index, position) => index === position) })))("requires exact source order $order", ({ order, valid }) => {
    const value = fixture(); value.sources = order.map(index => value.sources[index]) as never;
    expect(csmFeedSchema.safeParse(value).success).toBe(valid);
  });
  it.each([0, 1, 2, 3])("rejects unknown/duplicate source at index %i", index => {
    const value = fixture(); value.sources[index].source = "private_messages" as never;
    expect(csmFeedSchema.safeParse(value).success).toBe(false);
    value.sources[index].source = value.sources[(index + 1) % 4].source as never;
    expect(csmFeedSchema.safeParse(value).success).toBe(false);
  });
  it("preserves four required unknown placeholders when input health is unavailable", () => {
    expect(fixture().sources.map(row => row.source)).toEqual(CSM_SOURCE_NAMES);
    for (const source of fixture().sources) expect(source).toMatchObject({ status: "unknown", lastSuccessAt: null, ageSeconds: null });
  });
  it.each(["GREEN", "YELLOW", "RED", "INSUFFICIENT DATA"])("retains valid %s with only the generic unknown-reason fallback", light => {
    const data = snapshot(); data.clientRows[0].riskLevel = light; data.clientRows[0].safeReasonCode = "CUSTOM_PRIVATE_SENTINEL";
    const output = buildCsmFeed(data, { now, limit: 100, nextCursor: null });
    expect(output.clients[0].trafficLight).toBe(light);
    expect(output.clients[0].riskReason).toEqual({ code: "DASHBOARD_REVIEW", text: CSM_REASON_TEXTS.DASHBOARD_REVIEW });
    expect(JSON.stringify(output)).not.toContain("CUSTOM_PRIVATE_SENTINEL");
  });
  it("does not label a corrupt stored null risk as no assessment", () => {
    const data = snapshot(); data.clientRows[0].riskLevel = null;
    expect(() => buildCsmFeed(data, { now, limit: 100, nextCursor: null })).toThrow("CSM feed unavailable.");
    data.clientRows[0].caseId = null;
    expect(buildCsmFeed(data, { now, limit: 100, nextCursor: null }).clients[0]).toMatchObject({ trafficLight: null, riskReason: null, followUpDate: null, sourceFreshness: { caseUpdatedAt: null } });
  });
  it.each(["followUpDate", "caseUpdatedAt"])("rejects %s when there is no assessment", name => {
    const value = fixture(); value.clients[0].trafficLight = null; value.clients[0].riskReason = null;
    if (name === "followUpDate") value.clients[0].followUpDate = now.toISOString();
    else value.clients[0].sourceFreshness.caseUpdatedAt = now.toISOString();
    expect(csmFeedSchema.safeParse(value).success).toBe(false);
  });
  it("exports explicit closed tuple bounds and matrix branches for standards-based consumers", () => {
    const schema = createCsmFeedJsonSchema(); const properties = schema.properties as Record<string, Record<string, unknown>>;
    expect(properties.sources).toMatchObject({ minItems: 4, maxItems: 4, items: false });
    expect((properties.sources.prefixItems as { properties: { source: { const: string } } }[]).map(source => source.properties.source.const)).toEqual(CSM_SOURCE_NAMES);
    const client = properties.clients.items as { oneOf: unknown[] };
    expect(client.oneOf).toHaveLength(5);
  });
});
