import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-raw-json-parse/rules.ts";

describe("check-raw-json-parse rules", () => {
  it("flags JSON.parse inside try/catch blocks once per call", () => {
    const source = [
      "const parse = (raw: string) => {",
      "  try {",
      "    try { return JSON.parse(raw); } catch { return null; }",
      "  } catch { return null; }",
      "};",
    ].join("\n");
    const issues = findIssues("src/features/example.ts", source);
    expect(issues.map((issue) => issue.line)).toEqual([3]);
    expect(issues[0]?.rule).toBe("raw-json-parse");
    assertStringIncludes(issues[0]?.fix ?? "", "#shared/read-json.ts");
  });

  it("allows shared/read-json.ts, unguarded JSON.parse, and nested readJson callbacks", () => {
    const wrapped =
      "const f = () => { try { JSON.parse(raw); } catch { return null; } };";
    expect(findIssues("src/shared/read-json.ts", wrapped)).toEqual([]);

    const clean = [
      "const direct = JSON.parse(trusted);",
      "const f = () => {",
      "  try { const ok = readJson(() => JSON.parse(raw)); } catch { return null; }",
      "  try { JSON['parse'](raw); other.parse(raw); } catch { return null; }",
      "};",
    ].join("\n");
    expect(findIssues("src/features/clean.ts", clean)).toEqual([]);
  });
});
