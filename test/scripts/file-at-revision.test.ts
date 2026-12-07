import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { fileAtRevision } from "#scripts/file-at-revision.ts";
import type { RunCommand } from "#scripts/precommit/git.ts";

const fakeRun =
  (
    answers: Record<string, { code: number; stderr?: string; stdout?: string }>,
  ): RunCommand =>
  (command) => {
    const key = command[1] ?? "";
    const answer = answers[key] ?? { code: 0 };
    return Promise.resolve({
      code: answer.code,
      stderr: answer.stderr ?? "",
      stdout: answer.stdout ?? "",
      success: answer.code === 0,
    });
  };

describe("fileAtRevision", () => {
  it("returns the file text when present at the revision", async () => {
    const run = fakeRun({
      "ls-tree": { code: 0, stdout: "100644 blob abc\tfoo.txt\n" },
      show: { code: 0, stdout: "hello\n" },
    });
    expect(await fileAtRevision(run, "base123", "foo.txt")).toBe("hello\n");
  });

  it("returns undefined when the path is absent at the revision", async () => {
    const run = fakeRun({ "ls-tree": { code: 0, stdout: "" } });
    expect(await fileAtRevision(run, "base123", "foo.txt")).toBe(undefined);
  });

  it("throws when git ls-tree fails", async () => {
    const run = fakeRun({
      "ls-tree": { code: 128, stderr: "fatal: bad object base123\n" },
    });
    await expect(fileAtRevision(run, "base123", "foo.txt")).rejects.toThrow(
      "git ls-tree base123 -- foo.txt failed: fatal: bad object base123",
    );
  });

  it("throws when git show fails", async () => {
    const run = fakeRun({
      "ls-tree": { code: 0, stdout: "100644 blob abc\tfoo.txt\n" },
      show: { code: 128, stderr: "fatal: corrupt object\n" },
    });
    await expect(fileAtRevision(run, "base123", "foo.txt")).rejects.toThrow(
      "git show base123:foo.txt failed: fatal: corrupt object",
    );
  });
});
