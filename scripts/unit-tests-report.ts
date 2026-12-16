/**
 * Unit-test coverage report — the thin shell.
 * Run via `deno task unit-tests-report`, which grants
 * --allow-read=src,test,deno.json.
 *
 * Walks `src/` and `test/`, counts lines, and prints which source files still
 * need a mirrored unit test, which existing tests are thinnest, and which test
 * files don't line up to a source file. See `unit-tests-report-lib.ts` for the
 * mirror convention and the pure logic; this file is just the filesystem and
 * argument wiring, so it is never imported by tests.
 *
 * Usage:
 *   deno task unit-tests-report            # top 25 of each list
 *   deno task unit-tests-report --all      # every entry
 *   deno task unit-tests-report --json     # machine-readable report
 */

import { mapSequential } from "#fp";
import { carriesPureMarker } from "./check-effects/effects.ts";
import { scanTestTree } from "./test-tree-scan.ts";
import {
  findMisplacedTests,
  formatMisplacedSection,
  resolveImportToSourceOrNull,
  type TestImports,
} from "./unit-tests-report-imports.ts";
import {
  buildReport,
  countLines,
  DEFAULT_LIMIT,
  DEFAULT_OPTIONS,
  type FileLines,
  formatReport,
  isSourcePath,
  isTestPath,
  toJsonReport,
} from "./unit-tests-report-lib.ts";
import { collectFiles, collectFromFiles } from "./walk-files.ts";

/** A test file with its line count (for the ratio report), the `src/` paths it
 * exercises — its own and its non-utils helpers' — and whether it drives the
 * app through a helper (for the misplaced worklist). */
type TestFile = FileLines & TestImports;

/** The project's `#`-alias → target map, the input the import resolver needs. */
const readImportMap = async (): Promise<Record<string, string>> => {
  const config = JSON.parse(await Deno.readTextFile("deno.json"));
  return config.imports;
};

if (import.meta.main) {
  const args = new Set(Deno.args);
  const options = DEFAULT_OPTIONS;
  const importMap = await readImportMap();
  const sources = await collectFromFiles(
    [options.srcRoot],
    (root) => collectFiles(root, isSourcePath),
    (path, text) => [
      {
        lines: countLines(text),
        path,
        pure: carriesPureMarker(text),
      },
    ],
  );
  const scan = await scanTestTree({
    isTest: isTestPath,
    testRoot: options.testRoot,
  });
  const tests: TestFile[] = await mapSequential(
    async (path: string): Promise<TestFile> => ({
      imports: scan.subjectsOf(path),
      lines: countLines(await scan.readText(path)),
      loadsApp: scan.loadsAppOf(path),
      path,
    }),
  )([...scan.testTreeFiles].filter(isTestPath));
  const report = buildReport(sources, tests, options);
  // `#routes` is the app entry point; a test importing it is integration, not a
  // single-source unit, so it never counts as a misplaced mirror.
  const appEntry = resolveImportToSourceOrNull(
    "#routes",
    importMap,
    options.srcRoot,
  )!;
  const misplaced = findMisplacedTests(
    tests,
    sources.map((source) => source.path),
    options,
    appEntry,
  );

  if (args.has("--json")) {
    console.log(
      JSON.stringify({ ...toJsonReport(report), misplaced }, null, 2),
    );
  } else {
    const limit = args.has("--all") ? null : DEFAULT_LIMIT;
    console.log(
      [
        ...formatReport(report, limit),
        "",
        "Misplaced tests (import one source but live off its mirror — move them):",
        ...formatMisplacedSection(misplaced, limit),
      ].join("\n"),
    );
  }
}
