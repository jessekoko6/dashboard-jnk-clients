import { z } from "zod";
import { CSM_ALLOWED_REASON_CODES, CSM_SOURCE_NAMES, csmFeedSchema } from "./csmExportContract";

type SchemaNode = Record<string, unknown>;

/** Zod JSON export does not encode arbitrary refinements, and this version
 * emits tuple prefixItems without closed length. Add the exact constraints
 * deliberately and test the resulting 2020-12 schema with an independent engine.
 * No secrets, database, providers, scoring or request code is imported here.
 */
export function createCsmFeedJsonSchema() {
  const schema = z.toJSONSchema(csmFeedSchema, { target: "draft-2020-12" });
  const properties = schema.properties as Record<string, SchemaNode>;
  const sources = properties.sources;
  sources.minItems = CSM_SOURCE_NAMES.length;
  sources.maxItems = CSM_SOURCE_NAMES.length;
  sources.items = false;
  const sourceItems = sources.prefixItems as SchemaNode[];
  if (sourceItems.length !== CSM_SOURCE_NAMES.length) throw new Error("Invalid source schema.");
  for (const source of sourceItems) {
    source.oneOf = [
      { properties: { lastSuccessAt: { type: "null" }, ageSeconds: { type: "null" } } },
      { properties: { lastSuccessAt: { type: "string" }, ageSeconds: { type: "integer" } } },
    ];
  }

  const client = properties.clients.items as SchemaNode;
  client.oneOf = [
    ...Object.entries(CSM_ALLOWED_REASON_CODES).map(([trafficLight, codes]) => ({
      properties: {
        trafficLight: { const: trafficLight },
        riskReason: { type: "object", properties: { code: { enum: [...codes] } }, required: ["code"] },
      },
    })),
    {
      properties: {
        trafficLight: { type: "null" },
        riskReason: { type: "null" },
        followUpDate: { type: "null" },
        sourceFreshness: { properties: { caseUpdatedAt: { type: "null" } } },
      },
    },
  ];
  const clientProperties = client.properties as Record<string, SchemaNode>;
  clientProperties.assignedCoach.oneOf = [
    { properties: { source: { const: "UNASSIGNED" }, id: { type: "null" }, name: { type: "null" } } },
    { properties: { source: { enum: ["GHL_CONTACT_OWNER", "GHL_CUSTOM_FIELD", "TRACKER_REFERENCE", "UNKNOWN"] }, id: { type: "string" }, name: { type: "string" } } },
  ];
  return {
    ...schema,
    title: "JNK CSM feed v1 — exact sources and allowed assessment pairs",
    description: "Unpublished, disabled implementation. JSON Schema 2020-12 enforces exactly four ordered sources, fixed reason text, allowed traffic-light/reason pairs, null assessment dates, assigned-coach consistency and source timestamp/age null consistency. Timestamp age arithmetic and future freshness checks remain runtime validations. No credential or real client data included.",
  };
}
