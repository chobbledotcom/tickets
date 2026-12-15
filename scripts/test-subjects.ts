/**
 * What a test file actually exercises.
 *
 * A test rarely names its subject directly. It calls a shared helper — a
 * factory, a `shared.ts` next to its siblings — and that helper is what
 * imports the `src/` module under test. Reading only the test's own import
 * list therefore credits the test to whichever `src/` file it happened to
 * mention (a database client it seeds rows with, a CSRF helper it reads a
 * token from) and misses the module its assertions are really about.
 *
 * This module follows the imports: from the test file, through every `test/`
 * helper it reaches, collecting the `src/` files named on the way. It stops
 * at the `src/` boundary — a source's own imports are not the test's
 * subjects, or every test would exercise the whole tree. Helpers under
 * `test/test-utils/` name no subjects (see `TestSubjects`).
 *
 * The unit-test coverage report uses this to work out which source each test
 * covers. The mutation gate deliberately does not: it selects tests by the
 * mirror path alone, so a source whose test sits elsewhere is reported as
 * missing its direct suite and gets moved, rather than quietly running whatever
 * reaches it through a shared helper.
 *
 * Reading files is the caller's job: pass a `readText`, and the walk stays pure
 * enough to unit-test from an in-memory map.
 */

import { posix } from "node:path";
import { iterateUntilAsync, mapNotNullish, unique } from "#fp";
import { remembered } from "#shared/remembered.ts";
import {
  type ImportMap,
  parseImportSpecifiers,
  resolveImportToSourceOrNull,
} from "./unit-tests-report-imports.ts";

export type { ImportMap };

/** Reads a project-relative file's text. Missing files must throw. */
export type ReadText = (path: string) => Promise<string>;

/** Resolve a relative specifier against the file that wrote it. */
const resolveRelative = (fromFile: string, spec: string): string =>
  posix.join(posix.dirname(fromFile), spec);

/**
 * Resolve one import specifier written in `fromFile` to the project file it
 * names, or `null` when it names something outside the project (an npm or jsr
 * module, a std package). Both forms a project file can use are handled: a
 * `./`-relative path, and a `#` alias from the import map.
 */
export const resolveProjectImportOrNull = (
  spec: string,
  importMap: ImportMap,
  fromFile: string,
): string | null => {
  if (spec.startsWith("./") || spec.startsWith("../"))
    return resolveRelative(fromFile, spec);
  if (!spec.startsWith("#")) return null;
  for (const root of ["src", "test", "scripts", "cli"]) {
    const resolved = resolveImportToSourceOrNull(spec, importMap, root);
    if (resolved !== null) return resolved;
  }
  return null;
};

/**
 * Helpers under `test/test-utils/` are followed but add no subjects. Their
 * imports — a database row, a config value, a rendered page — are plumbing
 * nearly every test needs on the way, not what the test is about. Counting
 * them buries single-source findings under dozens of incidental imports.
 *
 * The walk still reads them, because a helper that drives the app (it imports
 * the `#routes` entry, or a route module under `#routes/…`) says the test is
 * an integration suite however it reaches the pages. `loadsApp` carries that
 * out; the misplaced-test list refuses to move such a test (issue #2312).
 */
export type TestSubjects = {
  /** True when a helper the test reaches imports the `#routes` app entry or a
   * route module under `#routes/…`. The test drives real pages, so it is an
   * integration suite, never a single-source unit. */
  loadsApp: boolean;
  /** Every `src/` file the test exercises: the ones it imports itself, plus
   * the ones imported on its behalf by helpers outside `test/test-utils/`. */
  subjects: string[];
};

export const collectTestSubjects = (
  testFile: string,
  readText: ReadText,
  importMap: ImportMap,
  testTreeFiles: ReadonlySet<string>,
): Promise<TestSubjects> =>
  iterateUntilAsync<WalkState, TestSubjects>(
    {
      loadsApp: false,
      queue: [testFile],
      subjects: new Set<string>(),
      visited: new Set<string>([testFile]),
    },
    stepWalk({ importMap, readText, testFile, testTreeFiles }),
  );

/** Read-only inputs shared across every step of one test-subject walk. */
type WalkContext = {
  importMap: ImportMap;
  readText: ReadText;
  testFile: string;
  testTreeFiles: ReadonlySet<string>;
};

/** Immutable state carried between steps of one test-subject walk. */
type WalkState = {
  /** Set when a helper the test reaches imports `#routes` or a module under
   * `#routes/…` — the test drives real pages, so it is an integration suite. */
  loadsApp: boolean;
  /** Test-tree files still to read; starts at the test file itself. */
  queue: readonly string[];
  subjects: ReadonlySet<string>;
  visited: ReadonlySet<string>;
};

/** Whether `file` sits under `test/test-utils/` — the shared plumbing nearly
 * every test reaches — however the walk's root spelled its path: an absolute
 * root walks absolute paths, and Windows writes `\` separators. */
const underTestUtils = (file: string): boolean =>
  /(^|\/)test\/test-utils\//.test(file.replaceAll("\\", "/"));

/** A helper worth reading: a test-tree file the walk has not read yet. */
const followsFrom = (
  context: WalkContext,
  visited: ReadonlySet<string>,
  path: string,
): boolean => context.testTreeFiles.has(path) && !visited.has(path);

/** Read the next queued file and return the updated walk state. */
const stepWalk = (context: WalkContext) => async (state: WalkState) => {
  const [file, ...rest] = state.queue;
  if (file === undefined) {
    return {
      done: true as const,
      value: { loadsApp: state.loadsApp, subjects: [...state.subjects] },
    };
  }
  const specs = parseImportSpecifiers(await context.readText(file));
  // The test names its own imports as subjects; so does a helper beside it.
  // The shared helpers under test/test-utils/ are plumbing nearly every test
  // needs, so their imports name no subject (see `TestSubjects`).
  const namesSubjects = file === context.testFile || !underTestUtils(file);
  // `#routes` names the app entry point; `#routes/…` are its route modules.
  const fileLoadsApp =
    file !== context.testFile &&
    specs.some((spec) => /^#routes(\/|$)/.test(spec));
  const resolved = mapNotNullish((spec: string) =>
    resolveProjectImportOrNull(spec, context.importMap, file),
  )(specs);
  const addedSubjects = namesSubjects
    ? resolved.filter((path) => path.startsWith("src/"))
    : [];
  const nextHelpers = unique(
    resolved.filter(
      (path) =>
        !path.startsWith("src/") && followsFrom(context, state.visited, path),
    ),
  );
  return {
    done: false as const,
    next: {
      loadsApp: fileLoadsApp || state.loadsApp,
      queue: [...rest, ...nextHelpers],
      subjects: new Set([...state.subjects, ...addedSubjects]),
      visited: new Set([...state.visited, ...nextHelpers]),
    },
  };
};

/** A `readText` that reads from disk once per path and caches the text, so a
 * helper shared by fifty tests is read one time for the whole walk. */
export const cachingReader = (read: ReadText): ReadText => remembered(read);
