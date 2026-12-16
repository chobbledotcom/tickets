import { isAbsolute } from "node:path";
import { sum } from "#fp";
import { walkGraphAsync } from "#scripts/fp.ts";
import { mapConcurrent } from "#shared/concurrency.ts";
import { directoryEntries } from "./walk-files.ts";

/** Deno test flags that take a separate value, which is never a file path. */
/* jscpd:ignore-start -- static Deno CLI flag table, not code */
const FILE_ARG_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--cert",
  "--conditions",
  "--config",
  "--env-file",
  "--ext",
  "--fail-fast",
  "--filter",
  "--ignore",
  "--junit-path",
  "--location",
  "--minimum-dependency-age",
  "--preload",
  "--require",
  "--seed",
  "--shuffle",
  "--v8-flags",
  "--watch",
  "--watch-exclude",
]);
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
      !FILE_ARG_VALUE_FLAGS.has(active[i - 1] ?? ""),
  );
};

const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git"]);
const READ_CONCURRENCY = 32;

const countMatches = (text: string, re: RegExp): number =>
  Array.from(text.matchAll(re)).length;

const countDeclarations = (text: string): number =>
  countMatches(text, TEST_DECLARATION_RE) +
  countMatches(text, TEST_OBJECT_DECLARATION_RE) +
  countMatches(text, TEST_STEP_RE);

const visitPath = async (
  path: string,
): Promise<{ item?: string; next: readonly string[] }> => {
  const stat = await Deno.stat(path).catch(() => null);
  if (stat?.isFile) {
    return TEST_FILE_RE.test(path) ? { item: path, next: [] } : { next: [] };
  }
  if (!stat?.isDirectory) return { next: [] };
  const entries = (await directoryEntries(path)).filter(
    (entry) => !SKIPPED_DIRS.has(entry.name),
  );
  return { next: entries.map((entry) => `${path}/${entry.name}`) };
};

const countInFile = async (path: string): Promise<number> => {
  const text = await Deno.readTextFile(path).catch(() => "");
  return countDeclarations(text);
};

export const estimateTapEventCount = async (
  cwd: string,
  args: string[],
): Promise<number | undefined> => {
  const fileArgs = collectFileArgs(args);
  if (fileArgs.length === 0) return;

  const roots = fileArgs.map((arg) =>
    isAbsolute(arg) ? arg : `${cwd}/${arg}`,
  );
  const testPaths = await walkGraphAsync(roots, visitPath);
  const counts = await mapConcurrent(READ_CONCURRENCY, countInFile)(testPaths);
  return sum(counts) || undefined;
};
