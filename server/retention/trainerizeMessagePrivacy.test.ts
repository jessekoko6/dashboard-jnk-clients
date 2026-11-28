import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { redactDiagnosticHeaders } from "../../shared/diagnosticPrivacy";

const headers = {
  Authorization: "SYNTHETIC_AUTH_SECRET",
  Cookie: "SYNTHETIC_COOKIE_SECRET",
  "Set-Cookie": "SYNTHETIC_RESPONSE_SECRET",
  "TR-SecretKey": "SYNTHETIC_TRAINERIZE_SECRET",
  "X-API-Key": "SYNTHETIC_API_SECRET",
  "Content-Type": "application/json",
};
describe("Trainerize message diagnostic privacy", () => {
  it("does not ship a browser log collector", () => {
    expect(existsSync("client/public/__manus__/debug-collector.js")).toBe(false);
    const vite = readFileSync("vite.config.ts", "utf8");
    expect(vite).not.toContain("debug-collector");
    expect(vite).not.toContain("/__manus__/logs");
  });
  it("redacts credentials again on the server for stale collector payloads", () => {
    const actual = redactDiagnosticHeaders(headers);
    for (const [name, value] of Object.entries(headers)) {
      expect(actual?.[name]).toBe(name === "Content-Type" ? value : "[REDACTED]");
    }
    expect(redactDiagnosticHeaders(null)).toBeUndefined();
    expect(redactDiagnosticHeaders(["unexpected"])).toBeUndefined();
  });
});
