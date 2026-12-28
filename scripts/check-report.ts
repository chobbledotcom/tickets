/**
 * How every repo-wide check reports itself: a success line when clean,
 * otherwise each finding, a count, and where the rule is written down.
 */

/** Where a check writes its output. */
export interface CheckOutput {
  log: (line: string) => void;
  logError: (line: string) => void;
}

export interface CheckReport extends CheckOutput {
  /** Each finding, already formatted for a reader. */
  found: string[];
  /** Where the rule lives, e.g. `"Comments are short" in AGENTS.md`. */
  guide: string;
  /** What one finding is called, e.g. `comment`. */
  noun: string;
  /** What to say when nothing was found. */
  success: string;
}

/** Anything a check found at a known line of a file. */
export interface LineIssue {
  line: number;
}

/** Sorts a check's findings the way a reader reads the file. */
export const byLine = (left: LineIssue, right: LineIssue): number =>
  left.line - right.line;

/**
 * One finding line in the format every repo-wide check uses:
 * `where [rule]: problem — fix`. `where` names the file (and the line or
 * key inside it) the finding sits at.
 */
export const formatFinding = (
  where: string,
  finding: { fix: string; problem: string; rule: string },
): string => `${where} [${finding.rule}]: ${finding.problem} — ${finding.fix}`;

/** Escape a value for the `::error`/`::warning` annotation format GitHub
 * Actions reads from a step's log. */
export const escapeAnnotationValue = (value: string): string =>
  value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

const MAX_GITHUB_ANNOTATIONS = 100;

/** One line-scoped error annotation for GitHub Actions logs. */
export interface ErrorAnnotation {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

/** Format up to 100 GitHub Actions `::error` annotations, appending an overflow
 * summary line when more entries exist. */
export const formatErrorAnnotations = (
  entries: readonly ErrorAnnotation[],
  overflowLine: (omitted: number) => string,
): string[] => {
  const lines = entries
    .slice(0, MAX_GITHUB_ANNOTATIONS)
    .map(
      ({ file, line, message }) =>
        `::error file=${escapeAnnotationValue(file)},line=${line}::${escapeAnnotationValue(message)}`,
    );
  return entries.length > MAX_GITHUB_ANNOTATIONS
    ? [...lines, overflowLine(entries.length - MAX_GITHUB_ANNOTATIONS)]
    : lines;
};

/** The console, which is where both entry scripts send their output. */
export const consoleOutput: CheckOutput = {
  log: console.log,
  logError: console.error,
};

/** Report a check's findings and return its process exit code. */
export const reportCheck = ({
  found,
  guide,
  log,
  logError,
  noun,
  success,
}: CheckReport): number => {
  if (found.length === 0) {
    log(success);
    return 0;
  }
  for (const line of found) logError(line);
  logError(`\n${found.length} ${noun} issue(s) found. See ${guide}.`);
  return 1;
};

/** Static metadata for a check whose findings come from one input argument. */
export interface PathCheckSpec<Input> {
  collect: (input: Input) => Promise<string[]>;
  guide: string;
  noun: string;
  success: (input: Input) => string;
}

/** Build a `(input, output) => Promise<number>` check runner. */
export const createPathCheck =
  <Input>({ collect, guide, noun, success }: PathCheckSpec<Input>) =>
  async (input: Input, output: CheckOutput): Promise<number> =>
    reportCheck({
      ...output,
      found: await collect(input),
      guide,
      noun,
      success: success(input),
    });
