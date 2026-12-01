import { describe, expect, it } from "vitest";
import { classifyAttendance, mergeAttendance, normalizeReportEmail } from "./zoomMatch";

const counts = new Map<string, number>([
  ["ada@example.com", 1],
  ["beau@example.com", 1],
  ["shared@example.com", 2],
]);

function classify(rows: { email: string | null; admitted: boolean }[], email: string | null, complete = true) {
  return classifyAttendance({ complete, rows, clientEmail: email, activeEmailCounts: counts });
}

describe("zoom email matching", () => {
  it("matches only a normalized exact email for an admitted participant", () => {
    expect(normalizeReportEmail("  Ada@Example.com ")).toBe("ada@example.com");
    expect(classify([{ email: "ada@example.com", admitted: true }], "Ada@Example.com")).toBe("yes");
    expect(classify([{ email: "ada+tag@example.com", admitted: true }], "ada@example.com")).toBe("unknown");
    expect(classify([{ email: null, admitted: true, name: "Ada Example" } as never], "ada@example.com")).toBe("unknown");
  });

  it("does not mark a client absent when the report is incomplete, empty, blank, or ambiguous", () => {
    const admitted = [{ email: "beau@example.com", admitted: true }];
    expect(classify(admitted, "ada@example.com", false)).toBe("unknown");
    expect(classify([], "ada@example.com")).toBe("unknown");
    expect(classify([{ email: null, admitted: true }], "ada@example.com")).toBe("unknown");
    expect(classify([{ email: "guest@elsewhere.test", admitted: true }], "ada@example.com")).toBe("unknown");
    expect(classify(admitted, "shared@example.com")).toBe("unknown");
    expect(classify(admitted, null)).toBe("unknown");
    expect(classify([{ email: "ada@example.com", admitted: false }], "ada@example.com")).toBe("unknown");
  });

  it("marks absent only when every admitted row is another unique active client", () => {
    expect(classify([{ email: "beau@example.com", admitted: true }], "ada@example.com")).toBe("no");
    expect(mergeAttendance(["no", "unknown"])).toBe("unknown");
    expect(mergeAttendance(["no", "yes"])).toBe("yes");
    expect(mergeAttendance(["no", "no"])).toBe("no");
  });
});
