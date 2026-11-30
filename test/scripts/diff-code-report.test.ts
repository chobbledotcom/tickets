import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { diffCodeReport } from "#scripts/diff-code-report.ts";
import {
  type GitStubAnswer,
  gitShow,
  holds,
  lsTree,
  stubRun,
} from "#test-utils/git-stub.ts";

const LINE_DIFF = "git diff --no-ext-diff --no-color --unified=0 main...HEAD";
const NAME_DIFF =
  "git diff --no-ext-diff --no-color --name-status -M base123...HEAD";

const fileAt = (
  revision: string,
  path: string,
  text: string,
): Record<string, GitStubAnswer> => ({
  [gitShow(revision, path)]: { code: 0, stdout: text },
  [lsTree(revision, path)]: holds(path),
});

describe("diffCodeReport", () => {
  test("prints the line table and then the token counts", async () => {
    const run = stubRun({
      [LINE_DIFF]: {
        code: 0,
        stdout: [
          "diff --git a/src/a.ts b/src/a.ts",
          "--- a/src/a.ts",
          "+++ b/src/a.ts",
          "@@ -1 +1,4 @@",
          "-const t = sum(a);",
          "+const t = sum(",
          "+  a,",
          "+  b,",
          "+);",
        ].join("\n"),
      },
      [NAME_DIFF]: { code: 0, stdout: "M\tsrc/a.ts\nA\ttest/a.test.ts\n" },
      "git merge-base main HEAD": { code: 0, stdout: "base123\n" },
      ...fileAt("base123", "src/a.ts", "const t = sum(a);"),
      ...fileAt("HEAD", "src/a.ts", "const t = sum(\n  a,\n  b,\n);"),
      ...fileAt("HEAD", "test/a.test.ts", "check();"),
    });
    const report = await diffCodeReport(run, "main");
    expect(report).toContain("  src : 5\n");
    expect(
      report.endsWith(
        [
          "Code tokens changed (added + removed). Comments, imports and layout do not count:",
          "  src : 3 (+3 -0)",
          "  test: 4 (+4 -0)",
        ].join("\n"),
      ),
    ).toBe(true);
  });

  test("throws when a git command fails", async () => {
    const run = stubRun({
      [LINE_DIFF]: { code: 128, stderr: "fatal: bad revision\n", stdout: "" },
    });
    await expect(diffCodeReport(run, "main")).rejects.toThrow(
      "git diff failed: fatal: bad revision",
    );
  });
});
