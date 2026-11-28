import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { csmFeedSchema } from "../server/retention/csmExportContract";
import { createCsmFeedJsonSchema } from "../server/retention/csmExportJsonSchema";

// Documentation only: importing the pure contract does not initialize a database,
// OAuth, provider integrations, credentials or worker. Never generate from real rows.
const directory = resolve(process.argv[2] ?? "/home/ubuntu/deliverables");
mkdirSync(directory, { recursive: true });
const documentation = readFileSync(resolve(directory, "JNK_CSM_Feed_Documentation.md"), "utf8");
const examples = [...documentation.matchAll(/```json\n([\s\S]*?)\n```/g)];
if (examples.length !== 1) throw new Error("Expected one fictional feed example.");
const fixture = csmFeedSchema.parse(JSON.parse(examples[0][1]));
if (!fixture.clients.every(client => client.clientName.startsWith("Fictional"))) {
  throw new Error("Only fictional documentation fixtures are allowed.");
}
// Includes machine-checkable source-length and semantic null/pair constraints.
const schema = createCsmFeedJsonSchema();
writeFileSync(resolve(directory, "JNK_CSM_Feed_Schema.json"), JSON.stringify(schema, null, 2) + "\n");
writeFileSync(resolve(directory, "JNK_CSM_Feed_Fictional_Example.json"), JSON.stringify(fixture, null, 2) + "\n");
console.log("Tightened offline schema and fictional example written; no database, credentials or source calls.");
