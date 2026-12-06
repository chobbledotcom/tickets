import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { runCommand, runInteractiveCommand } from "#scripts/precommit/git.ts";
import {
  getMergeConflictWarning,
  parseMergeTreeConflictedPaths,
} from "#scripts/precommit/merge-warning.ts";
import {
  canPrompt,
  canShowProgress,
  currentTerminalState,
} from "#scripts/precommit/terminal.ts";
import type { CapturedOutput } from "#scripts/process.ts";
import { capturedFail, capturedOk } from "#test-utils/captured-output.ts";

const fail = (code: number, stdout = "", stderr = ""): CapturedOutput =>
  capturedFail(code, stderr, stdout);

/** A 40-char SHA stdout line built from a single repeated character. */
const sha = (c: string): CapturedOutput => capturedOk(`${c.repeat(40)}\n`);

/** The six git-metadata responses getMergeConflictWarning reads before
 *  merge-tree: inside-work-tree, the remote URL, then four resolved SHAs. */
const gitMeta = (
  remote = "git@github.com:chobbledotcom/tickets.git",
): CapturedOutput[] => [
  capturedOk("true\n"),
  capturedOk(`${remote}\n`),
  sha("a"),
  sha("b"),
  sha("c"),
  sha("d"),
];

/** A `run` that returns each queued response in turn, then fail(128). */
const runFrom =
  (responses: CapturedOutput[]) =>
  (_cmd: string[]): Promise<CapturedOutput> =>
    Promise.resolve(responses.shift() ?? fail(128));

/** A merge-tree (--name-only) failure listing the given conflicted paths. */
const mergeTreeConflict = (...paths: string[]): CapturedOutput =>
  fail(
    1,
    [
      "e".repeat(40),
      ...paths,
      "",
      `Auto-merging ${paths[0]}`,
      `CONFLICT (content): Merge conflict in ${paths[0]}`,
    ].join("\n"),
  );

/** Like runFrom, but records every command for later assertion. */
const runRecording = (
  responses: CapturedOutput[],
): { calls: string[][]; run: (cmd: string[]) => Promise<CapturedOutput> } => {
  const calls: string[][] = [];
  return {
    calls,
    run: (cmd: string[]) => {
      calls.push(cmd);
      return Promise.resolve(responses.shift() ?? fail(128));
    },
  };
};

describe("precommit merge conflict warning", () => {
  test("parses conflicted paths from git merge-tree output", () => {
    const paths = parseMergeTreeConflictedPaths(
      [
        "5e89402821f6b187f36361df2f18c6db18d384a3",
        "src/a.ts",
        "src/b.ts",
        "",
        "Auto-merging src/a.ts",
        "CONFLICT (content): Merge conflict in src/a.ts",
      ].join("\n"),
    );

    expect(paths).toEqual(["src/a.ts", "src/b.ts"]);
  });

  test("returns a warning when origin main has merge conflicts", async () => {
    const { calls, run } = runRecording([
      ...gitMeta(),
      mergeTreeConflict("src/a.ts", "src/b.ts"),
    ]);

    const warning = await getMergeConflictWarning(run);

    expect(warning).toBe(
      "Heads up - this branch has 2 merge conflicts against git@github.com:chobbledotcom/tickets.git",
    );
    expect(calls.at(-1)).toEqual([
      "git",
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--merge-base",
      "cccccccccccccccccccccccccccccccccccccccc",
      "dddddddddddddddddddddddddddddddddddddddd",
      "origin/main",
    ]);
  });

  test("uses the requested warning wording for one conflicted path", async () => {
    const responses = [
      ...gitMeta("https://github.com/chobbledotcom/tickets.git"),
      mergeTreeConflict("src/a.ts"),
    ];

    await expect(getMergeConflictWarning(runFrom(responses))).resolves.toBe(
      "Heads up - this branch has 1 merge conflicts against https://github.com/chobbledotcom/tickets.git",
    );
  });

  test("does not warn when origin main merges cleanly", async () => {
    const run = runFrom([...gitMeta(), sha("e")]);
    await expect(getMergeConflictWarning(run)).resolves.toBeUndefined();
  });

  test("does not warn when required git metadata commands fail", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      fail(128, "", "fatal: no such remote 'origin'\n"),
    ]);
    await expect(getMergeConflictWarning(run)).resolves.toBeUndefined();
  });

  test("does not warn when required git metadata is blank", async () => {
    const run = runFrom([
      capturedOk("true\n"),
      capturedOk("\n"),
      sha("a"),
      sha("b"),
      sha("c"),
      sha("d"),
    ]);
    await expect(getMergeConflictWarning(run)).resolves.toBeUndefined();
  });

  test("does not warn when merge-tree cannot complete the check", async () => {
    const run = runFrom([
      ...gitMeta(),
      fail(128, "", "fatal: failure to merge\n"),
    ]);
    await expect(getMergeConflictWarning(run)).resolves.toBeUndefined();
  });

  test("does not warn when merge-tree reports no conflicted paths", async () => {
    const run = runFrom([...gitMeta(), fail(1, `${"e".repeat(40)}\n\n`)]);
    await expect(getMergeConflictWarning(run)).resolves.toBeUndefined();
  });

  test("does not warn outside a git work tree", async () => {
    const run = runFrom([fail(128, "", "fatal: not a git repository\n")]);
    await expect(getMergeConflictWarning(run)).resolves.toBeUndefined();
  });

  test("runs commands and captures output", async () => {
    await expect(
      runCommand([Deno.execPath(), "eval", "console.log('merge-warning')"]),
    ).resolves.toEqual({
      code: 0,
      stderr: "",
      stdout: "merge-warning\n",
      success: true,
    });
  });

  test("rejects an empty command", async () => {
    await expect(runCommand([])).rejects.toThrow("No command configured");
  });

  test("runs interactive commands", async () => {
    await expect(
      runInteractiveCommand([Deno.execPath(), "eval", ""]),
    ).resolves.toEqual({
      code: 0,
      stderr: "",
      stdout: "",
      success: true,
    });
  });

  test("rejects an empty interactive command", async () => {
    await expect(runInteractiveCommand([])).rejects.toThrow(
      "No command configured",
    );
  });
});

describe("precommit terminal behavior", () => {
  test("shows progress in git hooks where stdout is a terminal but stdin is not", () => {
    const hookTerminalState = { ci: false, stdin: false, stdout: true };

    expect(canShowProgress(hookTerminalState)).toBe(true);
    expect(canPrompt(hookTerminalState)).toBe(false);
  });

  test("does not show progress or prompt in CI", () => {
    const ciTerminalState = { ci: true, stdin: true, stdout: true };

    expect(canShowProgress(ciTerminalState)).toBe(false);
    expect(canPrompt(ciTerminalState)).toBe(false);
  });

  test("reads the current terminal state", () => {
    const state = currentTerminalState();

    expect(typeof state.ci).toBe("boolean");
    expect(typeof state.stdin).toBe("boolean");
    expect(typeof state.stdout).toBe("boolean");
  });
});
