import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { countLines, findIssues } from "#scripts/check-file-lengths/rules.ts";

describe("check-file-lengths rules", () => {
  test("counts the lines one file's content holds", () => {
    expect(countLines("a\nb\nc\n")).toBe(3);
    expect(countLines("a")).toBe(1);
    expect(countLines("\n")).toBe(1);
  });

  test("a file at the limit passes, newline included", () => {
    expect(findIssues("at.ts", `${"a;\n".repeat(199)}b\n`, 200)).toEqual([]);
  });

  test("flags a file over the limit", () => {
    const [issue] = findIssues("big.ts", "\n".repeat(500), 400);
    expect(issue?.rule).toBe("over-limit");
    assertStringIncludes(issue?.problem ?? "", "500 lines");
    expect(issue?.fix).toBe("split the file");
  });

  test("uses the default 500-line limit when none is given", () => {
    expect(findIssues("ok.ts", "\n".repeat(500))).toEqual([]);
    const [issue] = findIssues("too-long.ts", "\n".repeat(501));
    expect(issue?.rule).toBe("over-limit");
    assertStringIncludes(issue?.problem ?? "", "501 lines");
  });
});
