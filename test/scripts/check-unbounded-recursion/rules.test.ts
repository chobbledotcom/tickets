import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-unbounded-recursion/rules.ts";

describe("check-unbounded-recursion rules", () => {
  it("flags self-recursive declarations, arrows, named expressions, and wrapped functions", () => {
    const source = [
      "function dec(n: number): number { return n <= 0 ? 0 : dec(n - 1); }",
      "const arrow = (n: number): number => (n <= 0 ? 0 : arrow(n - 1));",
      "const named = function loop(n: number): number { return n <= 0 ? 0 : loop(n - 1); };",
      "const wrapped = ((n: number): number => (n <= 0 ? 0 : wrapped(n - 1))) as (n: number) => number;",
      "const viaCallback = (xs: number[][]): number[] => xs.flatMap((x) => viaCallback([x]));",
      "const dup = (n: number): number => (n <= 0 ? 0 : dup(n - 1) + dup(n - 2));",
    ].join("\n");
    const issues = findIssues("bad.ts", source);
    expect(issues.map((issue) => issue.line)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(issues.every((issue) => issue.rule === "unbounded-recursion")).toBe(
      true,
    );
    assertStringIncludes(issues[0]?.fix ?? "", "recursion-ignore");
  });

  it("ignores shadowed bindings, non-recursive calls, and anonymous functions", () => {
    const source = [
      "const f = (x: number) => {",
      "  const inner = (f: (n: number) => number) => f(x);",
      "  const namedInner = function f(n: number) { return n; };",
      "  { const f = (n: number) => n; f(x); }",
      "  { function f(n: number) { return n; } f(x); }",
      "  return inner(namedInner);",
      "};",
      "const anon = [1].map(function (n) { return n + 1; });",
      "let uninit: number;",
      "const noInit = 1;",
      "const [destructured] = [() => 1];",
      "function outer() { const other = () => 1; return other(); }",
    ].join("\n");
    expect(findIssues("clean.ts", source)).toEqual([]);
  });

  it("honors recursion-ignore markers and rejects short or unused markers", () => {
    const source = [
      "const walk = (n: number): number => {",
      "  // recursion-ignore: bounded by static tree depth",
      "  if (n > 0) return walk(n - 1);",
      "  return 0;",
      "};",
      "const trailing = (n: number): number =>",
      "  n <= 0 ? 0 : trailing(n - 1); // recursion-ignore: bounded by fixed depth",
      "// recursion-ignore: too short",
      "const badReason = (n: number): number => (n <= 0 ? 0 : badReason(n - 1));",
      "// recursion-ignore: covers no recursive call here",
      "const unused = 1;",
    ].join("\n");
    const issues = findIssues("markers.ts", source);
    expect(issues.map(({ line, rule }) => ({ line, rule }))).toEqual([
      { line: 8, rule: "marker-reason" },
      { line: 10, rule: "unused-marker" },
    ]);
  });
});
