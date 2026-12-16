import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { RunCommand } from "#scripts/precommit/git.ts";
import type { CapturedOutput } from "#scripts/process.ts";
import { defineEvidenceCommit } from "#scripts/specs/evidence/git.ts";
import { capturedFail, capturedOk } from "#test-utils/captured-output.ts";

const result = (stdout: string, success = true, stderr = ""): CapturedOutput =>
  success ? capturedOk(stdout) : capturedFail(1, stderr, stdout);

const gitFixture = (
  results: CapturedOutput[],
): {
  calls: Array<{ cmd: string[]; cwd: string | undefined }>;
  readCommit: (cwd: string) => Promise<string>;
} => {
  const calls: Array<{ cmd: string[]; cwd: string | undefined }> = [];
  const remaining = [...results];
  const run: RunCommand = (cmd, options) => {
    calls.push({ cmd, cwd: options?.cwd });
    const next = remaining.shift();
    if (!next) throw new Error("No Git fixture result remains");
    return Promise.resolve(next);
  };
  return { calls, readCommit: defineEvidenceCommit(run) };
};

describe("Cucumber evidence Git provenance", () => {
  it("returns the commit for a clean SHA-1 worktree", async () => {
    const commit = "a".repeat(40);
    const { calls, readCommit } = gitFixture([result(""), result(commit)]);

    expect(await readCommit("/repo")).toBe(commit);
    expect(calls).toEqual([
      {
        cmd: ["git", "status", "--porcelain=v1", "--untracked-files=all"],
        cwd: "/repo",
      },
      { cmd: ["git", "rev-parse", "HEAD"], cwd: "/repo" },
    ]);
  });

  it("rejects every dirty worktree state without reading HEAD", async () => {
    for (const status of [" M src/a.ts", "?? untracked.txt"]) {
      const { calls, readCommit } = gitFixture([result(`${status}\n`)]);
      await expect(readCommit("/repo")).rejects.toThrow(
        `Evidence must be captured from a clean Git worktree:\n${status}`,
      );
      expect(calls).toEqual([
        {
          cmd: ["git", "status", "--porcelain=v1", "--untracked-files=all"],
          cwd: "/repo",
        },
      ]);
    }
  });

  it("surfaces Git command failures", async () => {
    const failures = [
      [result("", false, "status failed")],
      [result(""), result("", false, "revision failed")],
    ];
    for (const results of failures) {
      const { readCommit } = gitFixture(results);
      await expect(readCommit("/repo")).rejects.toThrow("failed");
    }
  });

  it("rejects a non-SHA-1 commit", async () => {
    const commit = "b".repeat(64);
    const { readCommit } = gitFixture([result(""), result(commit)]);

    await expect(readCommit("/repo")).rejects.toThrow(
      `Git returned an invalid commit: ${commit}`,
    );
  });
});
