/**
 * IO shell for the single-assignment check: reads the source trees, asks git
 * which files the branch changed, and hands both to the pure comparison. Kept
 * thin so the logic stays testable.
 */

import { reportFound } from "#scripts/check-runner.ts";
import {
  mergeBaseOrThrow,
  type RunCommand,
  runGit,
} from "#scripts/precommit/git.ts";
import { REGISTRIES } from "#scripts/registry-ratchet/registries.ts";
import type { Ratchet } from "#scripts/registry-ratchet/run.ts";
import {
  collectFromFiles,
  collectGateScriptFiles,
} from "#scripts/walk-files.ts";
import { type BranchFiles, branchFiles } from "./changes.ts";
import {
  type FileScan,
  type TreeScan,
  treeCounts,
  treeFindings,
} from "./compare.ts";
import { analyzeFile } from "./rules.ts";

const NAME = "single-assignment";

/** One file's scan: its unmarked sites and its marker problems. */
const scanFile = (file: string, content: string): FileScan[] => [
  { file, ...analyzeFile(file, content) },
];

/** The scan of each source tree. Each tree is one root, named by its path. */
const scanTrees = (roots: readonly string[]): Promise<TreeScan[]> =>
  Promise.all(
    roots.map(async (tree) => ({
      files: await collectFromFiles([tree], collectGateScriptFiles, scanFile),
      tree,
    })),
  );

/** The stdout of one git command. A failed command throws. */
const gitOutput = async (run: RunCommand, args: string[]): Promise<string> => {
  const result = await runGit(run, args);
  if (!result.success) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
};

/** The files that the working tree changed and added since the merge base. */
const filesSince = async (
  run: RunCommand,
  mergeBase: string,
): Promise<BranchFiles> =>
  branchFiles(
    await gitOutput(run, ["diff", "--name-status", "-M", mergeBase]),
    await gitOutput(run, ["ls-files", "--others", "--exclude-standard"]),
  );

/** The single-assignment ratchet over `roots`. The record holds one count for
 * each root. */
export const singleAssignmentRatchet = (
  roots: readonly string[],
  run: RunCommand,
): Ratchet<"flat"> => ({
  fresh: async () => treeCounts(await scanTrees(roots)),
  name: NAME,
  run: async (accepted, output) => {
    const scans = await scanTrees(roots);
    const { added, changed } = await filesSince(
      run,
      await mergeBaseOrThrow(run, `${NAME} ratchet`),
    );
    return reportFound(
      output,
      treeFindings({ accepted, added, changed, scans }),
      REGISTRIES[NAME],
    );
  },
  shape: "flat",
});
