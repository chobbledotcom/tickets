import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { diffCodeReport } from "#scripts/diff-code-report.ts";
import { stateCell } from "#scripts/fp.ts";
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
  it("prints the line table and then the token counts", async () => {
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

  it("throws when a git command fails", async () => {
    const run = stubRun({
      [LINE_DIFF]: { code: 128, stderr: "fatal: bad revision\n", stdout: "" },
    });
    await expect(diffCodeReport(run, "main")).rejects.toThrow(
      "git diff failed: fatal: bad revision",
    );
  });

  it("bounds concurrent git subprocesses when reading many changed files", async () => {
    const paths = Array.from({ length: 16 }, (_, idx) => `src/f-${idx}.ts`);
    const answers: Record<string, GitStubAnswer> = {
      [LINE_DIFF]: { code: 0, stdout: "" },
      [NAME_DIFF]: {
        code: 0,
        stdout: `${paths.map((path) => `A\t${path}`).join("\n")}\n`,
      },
      "git merge-base main HEAD": { code: 0, stdout: "base123\n" },
      ...Object.assign(
        {},
        ...paths.map((path) => fileAt("HEAD", path, "export const v = 1;")),
      ),
    };
    const baseRun = stubRun(answers);
    const inFlight = stateCell(0);
    const peak = stateCell(0);
    const run: typeof baseRun = async (cmd) => {
      if (cmd[1] !== "ls-tree") return await baseRun(cmd);
      const current = inFlight.write(inFlight.get() + 1);
      if (current > peak.get()) peak.write(current);
      await Promise.resolve();
      const output = await baseRun(cmd);
      inFlight.write(inFlight.get() - 1);
      return output;
    };

    const report = await diffCodeReport(run, "main");
    expect(report).toContain("src : 96 (+96 -0)");
    expect(inFlight.get()).toBe(0);
    expect(peak.get()).toBe(8);
  });
});
