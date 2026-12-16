/**
 * IO shell for `deno task diff-code-lines`: run `git diff` once for the line
 * table and once for the changed file list, read each changed file on both
 * sides, and build the whole report.
 */

import { mapSubprocessIo } from "#scripts/fp.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import { formatReport, gitDiffArgs, tallyDiff } from "./diff-code-lines-lib.ts";
import {
  type ChangedText,
  formatTokenReport,
  type NameStatus,
  parseNameStatus,
  tallyTokens,
} from "./diff-code-tokens.ts";
import { fileAtRevision } from "./file-at-revision.ts";
import { gitStdout, type RunCommand } from "./precommit/git.ts";
import type { CapturedOutput } from "./process.ts";

/** Stop the report on a failed git command, naming its stderr. */
const failedGit =
  (args: string[]) =>
  (result: CapturedOutput): never => {
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  };

const gitText = (run: RunCommand, args: string[]): Promise<string> =>
  gitStdout(run, args, failedGit(args));

const sideText = (
  run: RunCommand,
  revision: string,
  path: string | undefined,
): Promise<string | undefined> =>
  path === undefined
    ? Promise.resolve(undefined)
    : fileAtRevision(run, revision, path);

const withTextsAt = async (
  { mergeBase, run }: { mergeBase: string; run: RunCommand },
  file: NameStatus,
): Promise<ChangedText> => ({
  ...file,
  newText: await sideText(run, "HEAD", file.newPath),
  oldText: await sideText(run, mergeBase, file.oldPath),
});

/** The full report for the branch's changes since it left `base`: the line
 *  table, then the token counts. */
export const diffCodeReport = async (
  run: RunCommand,
  base: string,
): Promise<string> => {
  const lines = tallyDiff(await gitText(run, gitDiffArgs(base)));
  const mergeBase = (await gitText(run, ["merge-base", base, "HEAD"])).trim();
  const names = parseNameStatus(
    await gitText(run, [
      "diff",
      "--no-ext-diff",
      "--no-color",
      "--name-status",
      "-M",
      `${mergeBase}...HEAD`,
    ]),
  );
  const files = await mapSubprocessIo(
    bindFirst(withTextsAt)({ mergeBase, run }),
  )(names);
  return `${formatReport(lines)}\n\n${formatTokenReport(tallyTokens(files))}`;
};
