import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-groupby-callback/rules.ts";

describe("check-groupby-callback rules", () => {
  it("flags bare identifiers and member expressions passed to Map.groupBy", () => {
    const source = [
      "const a = Map.groupBy(items, keyOf);",
      "const b = Map.groupBy(items, helper.keyOf);",
    ].join("\n");
    const issues = findIssues("group.ts", source);
    expect(issues.map((issue) => issue.line)).toEqual([1, 2]);
    expect(issues.map((issue) => issue.rule)).toEqual([
      "bare-groupby-callback",
      "bare-groupby-callback",
    ]);
    assertStringIncludes(issues[0]?.fix ?? "", "(item) => fn(item)");
  });

  it("allows inline arrow callbacks and unrelated calls", () => {
    const source = [
      "const a = Map.groupBy(items, (item) => keyOf(item));",
      "const b = Map.groupBy(items, function (item) { return keyOf(item); });",
      "const c = other.groupBy(items, keyOf);",
      "const d = Map['groupBy'](items, keyOf);",
      "const e = Map.groupBy(items);",
    ].join("\n");
    expect(findIssues("clean.ts", source)).toEqual([]);
  });
});
