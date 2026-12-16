import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { ContractsSchema } from "#scripts/contract-drift/dump.ts";
import {
  type DriftDeps,
  defaultDriftDeps,
  withoutCheckoutContext,
} from "#scripts/contract-drift/run.ts";
import type { CapturedOutput } from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

/** The machine ids one dump run printed, after the run held the dump's
 * shape. Sorted, so two runs compare as sets. */
const dumpedMachines = (dump: CapturedOutput): string[] => {
  expect(dump.success).toBe(true);
  const parsed = v.parse(ContractsSchema, JSON.parse(dump.stdout));
  return Object.keys(parsed.machines).sort();
};

const BASE_SHA = "0123456789abcdef0123456789abcdef01234567";
const okRun = (stdout = ""): CapturedOutput => ({
  code: 0,
  stderr: "",
  stdout,
  success: true,
});
const failedRun = (stderr: string): CapturedOutput => ({
  code: 128,
  stderr,
  stdout: "",
  success: false,
});
const NO_MAIN = failedRun("fatal: ambiguous argument 'origin/main'");

/** The git calls the base resolution makes, one constant per command. */
const MERGE_BASE = ["merge-base", "origin/main", "HEAD"];
const FETCH_MAIN = ["fetch", "origin", "main:refs/remotes/origin/main"];
const SHALLOW_CHECK = ["rev-parse", "--is-shallow-repository"];
const FETCH_FULL_HISTORY = [
  "fetch",
  "--unshallow",
  "origin",
  "+refs/heads/*:refs/remotes/origin/*",
];

/** The calls a shallow checkout makes: the main fetch, then the full
 * history fetch, with the merge base read again after each. */
const FULL_HISTORY_CALLS = [
  MERGE_BASE,
  FETCH_MAIN,
  MERGE_BASE,
  SHALLOW_CHECK,
  FETCH_FULL_HISTORY,
  MERGE_BASE,
];

/** The error the base resolution throws when origin/main stays missing. */
const NO_ORIGIN_MAIN =
  "This checkout has no origin/main even after a fetch, so the base dump has no older tree to run in. Fetch origin/main or use a full checkout, then run the command again";

/** Asserts the base resolution rejects with the standing error and carries
 * the failed git steps' stderr, so the cause never travels without its
 * message (issue #2740). */
const assertBaseError = async (deps: DriftDeps): Promise<void> => {
  let failure: unknown;
  try {
    await deps.mergeBase();
  } catch (reason) {
    failure = reason;
  }
  const message = failure instanceof Error ? failure.message : "";
  expectIncludesAll(message, [NO_ORIGIN_MAIN, NO_MAIN.stderr.trim()]);
};

/** A git for the base tests. It records every call in `calls` and answers
 * from `answers`, keyed by the joined command. An unmatched command
 * throws, so an unexpected call fails the test loudly. */
const fakeGit =
  (
    calls: string[][],
    answers: Record<string, () => CapturedOutput>,
  ): DriftDeps["git"] =>
  async (args) => {
    calls.push([...args]);
    const answer = answers[args.join(" ")];
    if (answer === undefined) {
      throw new Error(`unexpected git command: ${args.join(" ")}`);
    }
    return answer();
  };

describe("contract drift default dependencies", () => {
  it("captures a real git run", async () => {
    const deps = defaultDriftDeps();
    const result = await deps.git(["--version"]);
    expect(result.success).toBe(true);
    assertStringIncludes(result.stdout, "git version");
  });

  it("copies the dump module into a fresh directory", async () => {
    const deps = defaultDriftDeps();
    const dir = await deps.makeTempDir();
    await deps.copyDumpModule(dir);
    for (const file of ["dump.ts", "dump-entry.ts"]) {
      const copied = await Deno.stat(`${dir}/scripts/contract-drift/${file}`);
      expect(copied.isFile).toBe(true);
    }
    await deps.removeTree(dir);
    await expect(Deno.stat(dir)).rejects.toThrow();
  });

  it("runs the real dump entry and prints contracts", async () => {
    const deps = defaultDriftDeps();
    expect(dumpedMachines(await deps.runBaseDump(projectRoot))).toHaveLength(9);
  });

  it("runs the copied dump entry in a worktree at the merge base", async () => {
    const deps = defaultDriftDeps();
    // The copied dump must run in a tree without this branch's helpers,
    // so the worktree sits at the merge base.
    const base = await deps.mergeBase();
    const dir = await deps.makeTempDir();
    const worktree = `${dir}/base`;
    const added = await deps.git([
      "worktree",
      "add",
      "--detach",
      worktree,
      base,
    ]);
    expect(added.success).toBe(true);
    try {
      const baseOwn = dumpedMachines(await deps.runBaseDump(worktree));
      await deps.copyDumpModule(worktree);
      expect(dumpedMachines(await deps.runBaseDump(worktree))).toEqual(baseOwn);
    } finally {
      await deps.git(["worktree", "remove", "--force", worktree]);
      await deps.removeTree(dir);
    }
  });

  it("creates the base worktree under the checkout context a git hook leaks", async () => {
    // A pre-commit or pre-push hook runs its steps with GIT_DIR,
    // GIT_INDEX_FILE, and GIT_WORK_TREE pointed at this checkout. A worktree
    // child that inherits them wrote the base index through the worktree's
    // .git file, and the worktree add failed with "Not a directory".
    const deps = defaultDriftDeps({
      parentEnv: () => ({
        GIT_DIR: ".git",
        GIT_INDEX_FILE: ".git/index",
        GIT_WORK_TREE: ".",
        HOME: Deno.env.get("HOME") ?? "",
        PATH: Deno.env.get("PATH") ?? "",
      }),
    });
    const dir = await deps.makeTempDir();
    const worktree = `${dir}/base`;
    try {
      const added = await deps.git([
        "worktree",
        "add",
        "--detach",
        worktree,
        "HEAD",
      ]);
      expect(added.success).toBe(true);
    } finally {
      await deps.git(["worktree", "remove", "--force", worktree]);
      await deps.removeTree(dir);
    }
  });

  it("drops the hook's checkout context and keeps the rest of the env", () => {
    expect(
      withoutCheckoutContext({
        GIT_ALTERNATE_OBJECT_DIRECTORIES: ".git/objects",
        GIT_AUTHOR_NAME: "kept",
        GIT_CEILING_DIRECTORIES: "/home/user",
        GIT_COMMON_DIR: ".git",
        GIT_DIR: ".git",
        GIT_INDEX_FILE: ".git/index",
        GIT_OBJECT_DIRECTORY: ".git/objects",
        GIT_PREFIX: "",
        GIT_WORK_TREE: ".",
        HOME: "/home/user",
        PATH: "/bin",
        toString: "1",
      }),
    ).toEqual({
      GIT_AUTHOR_NAME: "kept",
      HOME: "/home/user",
      PATH: "/bin",
      toString: "1",
    });
  });

  it("resolves the base without a fetch when the checkout holds origin/main", async () => {
    const calls: string[][] = [];
    const deps = defaultDriftDeps({
      git: fakeGit(calls, {
        "merge-base origin/main HEAD": () => okRun(`${BASE_SHA}\n`),
      }),
    });
    expect(await deps.mergeBase()).toBe(BASE_SHA);
    expect(calls).toEqual([MERGE_BASE]);
  });

  it("fetches main when the checkout holds no origin/main", async () => {
    const calls: string[][] = [];
    let fetchedMain = false;
    const deps = defaultDriftDeps({
      git: fakeGit(calls, {
        "fetch origin main:refs/remotes/origin/main": () => {
          fetchedMain = true;
          return okRun();
        },
        "merge-base origin/main HEAD": () =>
          fetchedMain ? okRun(`${BASE_SHA}\n`) : NO_MAIN,
      }),
    });
    expect(await deps.mergeBase()).toBe(BASE_SHA);
    expect(calls).toEqual([MERGE_BASE, FETCH_MAIN, MERGE_BASE]);
  });

  it("fetches the full history when main alone brings no origin/main", async () => {
    const calls: string[][] = [];
    let unshallowed = false;
    const deps = defaultDriftDeps({
      git: fakeGit(calls, {
        "fetch --unshallow origin +refs/heads/*:refs/remotes/origin/*": () => {
          unshallowed = true;
          return okRun();
        },
        "fetch origin main:refs/remotes/origin/main": () => okRun(),
        "merge-base origin/main HEAD": () =>
          unshallowed ? okRun(`${BASE_SHA}\n`) : NO_MAIN,
        "rev-parse --is-shallow-repository": () => okRun("true\n"),
      }),
    });
    expect(await deps.mergeBase()).toBe(BASE_SHA);
    expect(calls).toEqual(FULL_HISTORY_CALLS);
  });

  it("throws when a complete checkout still holds no origin/main", async () => {
    const calls: string[][] = [];
    const deps = defaultDriftDeps({
      git: fakeGit(calls, {
        "fetch origin main:refs/remotes/origin/main": () => okRun(),
        "merge-base origin/main HEAD": () => NO_MAIN,
        "rev-parse --is-shallow-repository": () => okRun("false\n"),
      }),
    });
    await assertBaseError(deps);
    expect(calls).toEqual([MERGE_BASE, FETCH_MAIN, MERGE_BASE, SHALLOW_CHECK]);
  });

  it("throws when the full history still holds no origin/main", async () => {
    const calls: string[][] = [];
    const deps = defaultDriftDeps({
      git: fakeGit(calls, {
        "fetch --unshallow origin +refs/heads/*:refs/remotes/origin/*": () =>
          okRun(),
        "fetch origin main:refs/remotes/origin/main": () => okRun(),
        "merge-base origin/main HEAD": () => NO_MAIN,
        "rev-parse --is-shallow-repository": () => okRun("true\n"),
      }),
    });
    await assertBaseError(deps);
    expect(calls).toEqual(FULL_HISTORY_CALLS);
  });

  it("dumps the head's contracts in process", async () => {
    const deps = defaultDriftDeps();
    const head = await deps.headContracts();
    expect(Object.keys(head.machines)).toHaveLength(9);
  });
});
