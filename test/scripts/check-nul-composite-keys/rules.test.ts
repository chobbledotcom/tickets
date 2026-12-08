import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-nul-composite-keys/rules.ts";

/** Build a JS template-literal source snippet like `` `${left}${sep}${right}` ``. */
const tplExpr = (left: string, sep: string, right: string): string =>
  `\`\${${left}}${sep}\${${right}}\``;

describe("check-nul-composite-keys rules", () => {
  it("flags interpolated template literals containing NUL escapes", () => {
    const source = [
      `const a = ${tplExpr("left", "\\0", "right")};`,
      `const b = ${tplExpr("left", "\\x00", "right")};`,
      `const c = ${tplExpr("left", "\\u0000", "right")};`,
    ].join("\n");
    const issues = findIssues("keys.ts", source);
    expect(issues.map((issue) => issue.line)).toEqual([1, 2, 3]);
    expect(issues.every((issue) => issue.rule === "nul-composite-key")).toBe(
      true,
    );
    assertStringIncludes(issues[0]?.fix ?? "", "groupToNestedMap");
  });

  it("ignores plain templates without interpolation, strings, and comments", () => {
    const source = [
      `// ${tplExpr("a", "\\0", "b")}`,
      'const literal = "a\\0b";',
      "const staticTpl = `a\\0b`;",
      `const clean = ${tplExpr("a", ":", "b")};`,
    ].join("\n");
    expect(findIssues("clean.ts", source)).toEqual([]);
  });

  it("handles tagged templates with raw invalid escapes cleanly", () => {
    const source = `const raw = String.raw\`\${${"a"}}\\u\`;`;
    expect(findIssues("raw.ts", source)).toEqual([]);
  });
});
