// effects: pure
/**
 * The files that a branch changed since its merge base, read from git output.
 * A file that git reports as added, or that nobody tracks yet, is new. A
 * renamed file is changed but not new, so a move does not turn old code into
 * new code.
 */

/** The files that the branch changed, and the files that it added. */
export interface BranchFiles {
  added: ReadonlySet<string>;
  changed: ReadonlySet<string>;
}

/** One line of `git diff --name-status -M`: the status, then one path, or two
 * for a rename or a copy. */
const statusLine = (line: string): { path: string; status: string } => {
  const [status, ...paths] = line.split("\t");
  const path = paths.at(-1);
  if (status === undefined || path === undefined) {
    throw new Error(`git printed a status line that holds no path: ${line}`);
  }
  return { path, status };
};

/** The lines of one git output, without the empty ones. */
const linesOf = (text: string): string[] =>
  text.split("\n").filter((line) => line !== "");

/** The files of a branch, from `git diff --name-status -M <base>` and
 * `git ls-files --others --exclude-standard`. A deleted file is not read. */
export const branchFiles = (
  diffText: string,
  untrackedText: string,
): BranchFiles => {
  const entries = linesOf(diffText)
    .map(statusLine)
    .filter(({ status }) => !status.startsWith("D"));
  const untracked = linesOf(untrackedText);
  return {
    added: new Set([
      ...entries
        .filter(({ status }) => status === "A" || status.startsWith("C"))
        .map(({ path }) => path),
      ...untracked,
    ]),
    changed: new Set([...entries.map(({ path }) => path), ...untracked]),
  };
};
