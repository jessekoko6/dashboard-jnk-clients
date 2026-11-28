import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const needle = ["ma", "nus"].join("");

function filesIn(dir: string): string[] {
  const info = statSync(dir, { throwIfNoEntry: false });
  if (!info?.isDirectory()) return [];
  return readdirSync(dir).flatMap(entry => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return filesIn(full);
    if (!/\.(ts|tsx|js|css)$/.test(full) || full.endsWith(".test.ts")) return [];
    return [full];
  });
}

describe("runtime sources", () => {
  it("does not name the old host platform", () => {
    const hits = ["server", "client/src", "shared"].flatMap(dir =>
      filesIn(path.join(root, dir)).filter(file => readFileSync(file, "utf8").toLowerCase().includes(needle))
    );
    expect(hits).toEqual([]);
  });
});
