import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-non-null-assertions/rules.ts";

describe("check-non-null-assertions rules", () => {
  it("flags postfix non-null assertions on expressions, calls, and index reads", () => {
    const source = [
      "const a = xs[0]!;",
      "const b = map.get(key)!.name;",
      "const c = fn()!;",
    ].join("\n");
    const issues = findIssues("bad.ts", source);
    expect(issues.map((issue) => issue.line)).toEqual([1, 2, 3]);
    expect(issues.every((issue) => issue.rule === "non-null-assertion")).toBe(
      true,
    );
    assertStringIncludes(issues[0]?.fix ?? "", "requireValue");
  });

  it("allows boolean negation, inequality operators, and narrowed reads", () => {
    const source = [
      "const ok = !flag && a !== b && a != null;",
      "const first = xs[0] ?? '';",
      "const value = requireValue(xs[0], 'missing');",
    ].join("\n");
    expect(findIssues("clean.ts", source)).toEqual([]);
  });
});
