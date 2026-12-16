import { lazyRef } from "#fp";
import { removeIfPresent } from "#scripts/cleanup.ts";
import { statOrNull } from "#scripts/not-found.ts";
import {
  captureOutput,
  denoCommand,
  INHERIT_STDIO,
  removeTree,
} from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { errorMessage } from "#shared/error-message.ts";
import type { ParsedArgs } from "./args.ts";
import {
  checkFailedLine,
  cleanupFailedLine,
  fetchArgs,
  fetchFailedLine,
  labelFor,
  mergeArgs,
  notMergeableHeader,
  resolveBaseArgs,
  resolveFailedLine,
  resolveHeadArgs,
  successLine,
  unmergedArgs,
  worktreeArgs,
  worktreeFailedLine,
  worktreeRemoveArgs,
} from "./plan.ts";

/** One captured git run. */
export type CommandResult = {
  success: boolean;
  stderr: string;
  stdout: string;
};

/** The outside world the check touches. The tests replace every member. */
export interface MergeTreeDeps {
  /** Run one program with captured output. */
  command(
    program: string,
    args: readonly string[],
    cwd?: string,
  ): Promise<CommandResult>;
  /** Copy the pinned stripe-mock binary into the worktree when one exists. */
  copyStripeMock(worktree: string): Promise<void>;
  /** Run one deno task with inherited output; resolves to its exit code. */
  denoTask(task: string, cwd: string): Promise<number>;
  /** Print one line of progress. */
  log(line: string): void;
  /** Create the throwaway directory that holds the worktree. */
  makeTempDir(): Promise<string>;
  /** Delete a directory tree. */
  removeTree(path: string): Promise<void>;
}

/** The real outside world: git runs captured, deno tasks inherited. The
 *  stripe-mock source is a parameter so tests can name a missing binary. */
export const defaultDeps = (
  stripeMockSource = `${projectRoot}/.bin/stripe-mock`,
): MergeTreeDeps => ({
  command: async (program, args, cwd) => {
    const captured = await captureOutput(
      new Deno.Command(program, {
        args: [...args],
        cwd: cwd ?? projectRoot,
        stderr: "piped",
        stdin: "null",
        stdout: "piped",
      }),
    );
    return {
      stderr: captured.stderr,
      stdout: captured.stdout,
      success: captured.success,
    };
  },
  copyStripeMock: async (worktree) => {
    const stat = await statOrNull(stripeMockSource);
    if (stat === null || !stat.isFile) return;
    await Deno.mkdir(`${worktree}/.bin`, { recursive: true });
    await Deno.copyFile(stripeMockSource, `${worktree}/.bin/stripe-mock`);
  },
  denoTask: async (task, cwd) => {
    const status = await denoCommand(["task", task], {
      cwd,
      ...INHERIT_STDIO,
    }).output();
    return status.code;
  },
  log: (line) => console.log(line),
  makeTempDir: () => Deno.makeTempDir({ prefix: "merged-tree-" }),
  removeTree: (path) => removeTree(path),
});

/** The two tasks that decide the merged tree, in fail-fast order. */
const TREE_TASKS = ["typecheck", "test"] as const;

/** Trial-merge the head into the worktree. Returns the exit code 1 when the
 *  merge conflicts, or undefined when the merge went clean. */
const trialMerge = async (
  deps: MergeTreeDeps,
  label: string,
  base: string,
  headSha: string,
  tempDir: string,
): Promise<number | undefined> => {
  const merged = await deps.command("git", mergeArgs(headSha), tempDir);
  if (merged.success) return;
  deps.log(notMergeableHeader(label, base));
  const detail = merged.stderr.trim();
  if (detail.length > 0) deps.log(detail);
  const paths = (await deps.command("git", unmergedArgs(), tempDir)).stdout
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one.length > 0);
  for (const path of paths) deps.log(`  conflicted: ${path}`);
  return 1;
};

/** Run the tree tasks on the merged tree. Returns the exit code 2 when one
 *  fails, or undefined when all pass. */
const runTreeTasks = async (
  deps: MergeTreeDeps,
  label: string,
  base: string,
  tempDir: string,
): Promise<number | undefined> => {
  for (const task of TREE_TASKS) {
    deps.log(`running ${task} on the merged tree`);
    if ((await deps.denoTask(task, tempDir)) !== 0) {
      deps.log(checkFailedLine(label, base, task));
      return 2;
    }
  }
  return;
};

/** A rejection as a failed command result, for catch paths. */
const failedResult = (error: unknown): CommandResult => ({
  stderr: errorMessage(error),
  stdout: "",
  success: false,
});

/** Remove the trial worktree and return its failure line, if any. */
const removeWorktreeFailure = async (
  deps: MergeTreeDeps,
  tempDir: string,
): Promise<string[]> => {
  const removed = await deps
    .command("git", worktreeRemoveArgs(tempDir))
    .catch(failedResult);
  if (removed.success) return [];
  const detail = removed.stderr.trim();
  return [
    `could not remove the worktree at ${tempDir}${detail.length > 0 ? `: ${detail}` : ""}. Run: git worktree prune`,
  ];
};

/** Remove the worktree and its throwaway directory. Both attempts run
 *  independently and every failure is collected, so one attempt cannot hide
 *  another. Returns false when any attempt left state behind. */
const cleanup = async (
  deps: MergeTreeDeps,
  tempDir: string,
  added: boolean,
): Promise<boolean> => {
  const worktreeFailures = added
    ? await removeWorktreeFailure(deps, tempDir)
    : [];
  // worktree remove already deleted the directory, so a NotFound here is
  // the expected leftover of a successful removal.
  const dirFailures = await removeIfPresent(tempDir, deps.removeTree).then(
    (): string[] => [],
    (error: unknown) => [
      `could not remove the throwaway directory at ${tempDir}: ${errorMessage(error)}`,
    ],
  );
  const failures = [...worktreeFailures, ...dirFailures];
  for (const failure of failures) deps.log(`warning: ${failure}`);
  return failures.length === 0;
};

/** Resolve one ref to its commit. Returns undefined, with the diagnostic
 *  logged, when the ref does not name a commit on origin. */
const resolveSha = async (
  deps: MergeTreeDeps,
  label: string,
  base: string,
  args: readonly string[],
): Promise<string | undefined> => {
  const resolved = await deps.command("git", args);
  if (!resolved.success) {
    deps.log(resolveFailedLine(label, base));
    deps.log(resolved.stderr.trim());
    return;
  }
  return resolved.stdout.trim();
};

/** Resolve the fetched head and the origin base. Returns undefined, with the
 *  diagnostic logged, when either ref does not name a commit on origin. */
const resolveShas = async (
  deps: MergeTreeDeps,
  label: string,
  base: string,
): Promise<{ baseSha: string; headSha: string } | undefined> => {
  const headSha = await resolveSha(deps, label, base, resolveHeadArgs());
  if (headSha === undefined) return;
  const baseSha = await resolveSha(deps, label, base, resolveBaseArgs(base));
  if (baseSha === undefined) return;
  return { baseSha, headSha };
};

type RunGit = (
  args: string[],
  failedLine: (head: string, base: string) => string,
) => Promise<boolean>;

/** Create the trial worktree inside `tempDir`, run the merge and tree tasks,
 *  and always clean up on both normal return and thrown errors. */
const runInsideTempDir = async (
  deps: MergeTreeDeps,
  label: string,
  base: string,
  headSha: string,
  baseSha: string,
  tempDir: string,
  runGit: RunGit,
): Promise<number> => {
  const [isAdded, setAdded] = lazyRef(() => false);
  const verdict = await (async (): Promise<number> => {
    if (!(await runGit(worktreeArgs(tempDir, baseSha), worktreeFailedLine))) {
      return 3;
    }
    setAdded(true);
    await deps.copyStripeMock(tempDir);
    const mergeResult = await trialMerge(deps, label, base, headSha, tempDir);
    if (mergeResult !== undefined) return mergeResult;
    return (await runTreeTasks(deps, label, base, tempDir)) ?? 0;
  })().catch(async (error: unknown) => {
    await cleanup(deps, tempDir, isAdded());
    throw error;
  });
  const cleaned = await cleanup(deps, tempDir, isAdded());
  if (!cleaned) {
    deps.log(cleanupFailedLine());
    return 2;
  }
  if (verdict === 0) deps.log(successLine(label, base));
  return verdict;
};

/** Run the check: fetch, trial-merge the head into a throwaway worktree at
 *  the base, run the tree tasks there, and clean the worktree up. Returns the
 *  process exit code: 0 pass, 1 the head does not merge cleanly, 2 a merged-
 *  tree task fails or the cleanup left state behind, 3 the inputs name no
 *  refs on origin. */
export const runMergedTreeCheck = async (
  parsed: ParsedArgs,
  deps: MergeTreeDeps,
): Promise<number> => {
  const label = labelFor(parsed.head);
  const runGit: RunGit = async (args, failedLine) => {
    const result = await deps.command("git", args);
    if (result.success) return true;
    deps.log(failedLine(label, parsed.base));
    deps.log(result.stderr.trim());
    return false;
  };
  if (!(await runGit(fetchArgs(parsed.head, parsed.base), fetchFailedLine))) {
    return 3;
  }
  const resolved = await resolveShas(deps, label, parsed.base);
  if (resolved === undefined) return 3;
  const tempDir = await deps.makeTempDir();
  return await runInsideTempDir(
    deps,
    label,
    parsed.base,
    resolved.headSha,
    resolved.baseSha,
    tempDir,
    runGit,
  );
};
