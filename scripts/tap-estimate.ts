import { isAbsolute } from "node:path";
import { mapParallel, sum } from "#fp";
import { directoryEntries } from "./walk-files.ts";

/** Deno test flags that take a separate value, which is never a file path. */
/* jscpd:ignore-start -- static Deno CLI flag table, not code */
const FILE_ARG_VALUE_FLAGS: Record<string, true> = {
  "--cert": true,
  "--conditions": true,
  "--config": true,
  "--env-file": true,
  "--ext": true,
  "--fail-fast": true,
  "--filter": true,
  "--ignore": true,
  "--junit-path": true,
  "--location": true,
  "--minimum-dependency-age": true,
  "--preload": true,
  "--require": true,
  "--seed": true,
  "--shuffle": true,
  "--v8-flags": true,
  "--watch": true,
  "--watch-exclude": true,
};
/* jscpd:ignore-end */

const TEST_FILE_RE =
  /(^|[/\\])__tests__[/\\].+\.[cm]?tsx?$|(^|[/\\])[^/\\]+(?:[._]test)\.[cm]?tsx?$/;

const TEST_DECLARATION_RE = /(^|[^\w$.])(?:Deno\.test|describe|it|test)\s*\(/g;
const TEST_OBJECT_DECLARATION_RE =
  /(^|[^\w$.])(?:Deno\.test|describe|it|test)\s*\{/g;
const TEST_STEP_RE = /\.\s*step\s*\(/g;

/** Whether args carry the flag in either Deno form: `--flag` or `--flag=value`. */
const hasFlag =
  (flag: string) =>
  (args: readonly string[]): boolean =>
    args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));

export const hasReporterArg = hasFlag("--reporter");

/** Whether the run will not report every declaration its files carry: it
 *  selects a subset of tests (--filter) or stops at the first failure
 *  (--fail-fast). A declaration count would then name tests the run never
 *  meant to report. */
export const skipsDeclaredTests = (args: string[]): boolean =>
  hasFlag("--filter")(args) || hasFlag("--fail-fast")(args);

const collectFileArgs = (args: string[]): string[] => {
  const stopAt = args.indexOf("--");
  const active = stopAt === -1 ? args : args.slice(0, stopAt);
  return active.filter(
    (arg, i) =>
      arg.length > 0 &&
      !arg.startsWith("-") &&
      !FILE_ARG_VALUE_FLAGS[active[i - 1] ?? ""],
  );
};

const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git"]);

const countMatches = (text: string, re: RegExp): number =>
  Array.from(text.matchAll(re)).length;

const countDeclarations = (text: string): number =>
  countMatches(text, TEST_DECLARATION_RE) +
  countMatches(text, TEST_OBJECT_DECLARATION_RE) +
  countMatches(text, TEST_STEP_RE);

const countInPath = async (path: string): Promise<number> => {
  const stat = await Deno.stat(path).catch(() => null);
  if (stat?.isFile) {
    if (!TEST_FILE_RE.test(path)) return 0;
    const text = await Deno.readTextFile(path).catch(() => "");
    return countDeclarations(text);
  }
  if (!stat?.isDirectory) return 0;
  const entries = (await directoryEntries(path)).filter(
    (entry) => !SKIPPED_DIRS.has(entry.name),
  );
  return sum(
    await mapParallel((entry: Deno.DirEntry) =>
      countInPath(`${path}/${entry.name}`),
    )(entries),
  );
};

export const estimateTapEventCount = async (
  cwd: string,
  args: string[],
): Promise<number | undefined> => {
  const fileArgs = collectFileArgs(args);
  if (fileArgs.length === 0) return;

  const counts = await mapParallel((arg: string) =>
    countInPath(isAbsolute(arg) ? arg : `${cwd}/${arg}`),
  )(fileArgs);

  return sum(counts) || undefined;
};
