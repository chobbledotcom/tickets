/**
 * Group test files into generated entry modules so many files share one
 * isolate.
 *
 * `deno test` runs every test file in its own isolate, and each isolate
 * re-evaluates the whole app module graph — several hundred milliseconds of
 * CPU per file, times ~940 files per full run. A group entry file simply
 * imports a shard of test files, so all of them register their tests into one
 * isolate and the module graph is evaluated once per group instead. The
 * focused runner (`deno task test:files`) never groups — you always get the
 * exact files you asked for, each in its own isolate.
 *
 * Files with global (module-level) BDD hooks cannot be merged: with
 * @std/testing/bdd a module-level `beforeEach(...)` applies to the whole
 * module, and registering a global hook after another module's tests is an
 * error. Those files run as their own entries, exactly as before. The same
 * escape is available to any file that genuinely needs its own isolate: give
 * it a module-level `// test-groups: run-alone` comment.
 */

import { isAbsolute, join, relative } from "node:path";
import { isOneOf, iterateUntil, range } from "#fp";
import { follow, mapFileIo } from "#scripts/fp.ts";
import { removeIfPresent } from "./cleanup.ts";
import { blankSpans } from "./typescript-lex.ts";
import { isSourcePath, isTestPath } from "./unit-tests-report-lib.ts";
import { collectFiles } from "./walk-files.ts";
import { parseWorkerCount } from "./workers.ts";

/** Where the generated group entry files live, relative to the project root.
 * Outside test/ so tree-walking checks (code quality, i18n coverage) never see
 * them, and gitignored. */
export const GROUPS_DIR = ".test-groups";

/** Marker a test file can carry to opt out of isolate sharing. */
export const RUN_ALONE_MARKER = "test-groups: run-alone";

/** Marker a helper file can carry when it is a spawned test child's entry,
 * never an import of a grouped suite: its module-level hook is deliberate. */
export const CHILD_FIXTURE_MARKER = "test-groups: child-fixture";

// A hook call at column 0 is a *global* BDD hook (inside a describe it is
// always indented — Biome enforces the formatting). A module-level
// useSetting call hides the same bug behind an expression. The helper wraps
// beforeEach and afterEach, so a top-level call pins every test in the
// isolate under root-scoped hooks. A worker whose isolate carries such
// hooks dies at shutdown with no failed test and no stderr (found by the
// bisect behind issue #2508).
const GLOBAL_HOOK_SOURCES = [/^(?:beforeAll|beforeEach|afterAll|afterEach)\(/m];

/** The test-utils helper whose module-level call registers root hooks. */
const WRAPPER_HOOK = "useSetting";

/** Whether the name at `index` is `callee`, stands alone, and is called: no
 *  letter, digit, `_`, `$`, or dot before it, and a `(` after any spaces. */
const callsCallee = (
  source: string,
  index: number,
  callee: string,
): boolean => {
  if (!source.startsWith(callee, index)) return false;
  const before = index === 0 ? "" : source[index - 1]!;
  if (/[A-Za-z0-9_$.]/.test(before)) return false;
  const after = follow(index + callee.length, (pos) =>
    source[pos] === " " || source[pos] === "\t" ? pos + 1 : undefined,
  );
  return source[after] === "(";
};

const isOpener = isOneOf(["(", "[", "{"]);

const isCloser = isOneOf([")", "]", "}"]);

const CONTROL_FLOW_KEYWORDS: ReadonlySet<string> = new Set([
  "await",
  "catch",
  "for",
  "if",
  "switch",
  "while",
  "with",
]);

const FUNCTION_HEAD_TAILS: ReadonlySet<string> = new Set(["*", ">", "]"]);

const ARROW_BLOCK_OPEN = /^\s*\{/;

/** The arrow-body state after one code character: a braceless `=>` opens a
 *  body, and the statement's `;` closes it. */
const arrowStateAfter = (
  code: string,
  index: number,
  inArrowBody: boolean,
): boolean => {
  const char = code[index]!;
  if (char === ";") return false;
  if (inArrowBody) return true;
  return (
    char === "=" &&
    code[index + 1] === ">" &&
    !ARROW_BLOCK_OPEN.test(code.slice(index + 2))
  );
};

const prevNonSpace = (code: string, from: number): number =>
  follow(from, (pos) =>
    pos >= 0 && /\s/.test(code[pos]!) ? pos - 1 : undefined,
  );

type BackScan = { depth: number; pos: number };

const scanBackwards = (
  code: string,
  initial: BackScan,
  step: (char: string, state: BackScan) => number | BackScan,
): number =>
  iterateUntil<BackScan, number>(initial, (state) => {
    if (state.pos < 0) return { done: true, value: -1 };
    const next = step(code[state.pos]!, state);
    return typeof next === "number"
      ? { done: true, value: next }
      : { done: false, next };
  });

const stopsReturnType = (code: string, pos: number, char: string): boolean =>
  char === ";" || (char === "=" && code[pos + 1] !== ">");

const stepReturnTypeChar = (
  code: string,
  pos: number,
  char: string,
): number | BackScan => {
  if (char === ":") {
    const before = prevNonSpace(code, pos - 1);
    return code[before] === ")" ? before : -1;
  }
  return stopsReturnType(code, pos, char) ? -1 : { depth: 0, pos: pos - 1 };
};

/** Walk backwards across a return type annotation to find the `)` that closes
 *  a function's parameter list, or -1 if no parameter list precedes `{`. */
const findParameterListEnd = (code: string, prev: number): number => {
  if (code[prev] === ")") return prev;
  if (code[prev] === ":") return -1;
  return scanBackwards(
    code,
    { depth: 0, pos: prev },
    (char, { depth, pos }) => {
      if (isCloser(char)) return { depth: depth + 1, pos: pos - 1 };
      if (isOpener(char)) {
        return depth === 0 ? -1 : { depth: depth - 1, pos: pos - 1 };
      }
      return depth === 0
        ? stepReturnTypeChar(code, pos, char)
        : { depth, pos: pos - 1 };
    },
  );
};

const matchingOpenParen = (code: string, closeParen: number): number =>
  scanBackwards(
    code,
    { depth: 1, pos: closeParen - 1 },
    (char, { depth, pos }) => {
      const nextDepth = depth + (char === ")" ? 1 : char === "(" ? -1 : 0);
      return nextDepth === 0 ? pos : { depth: nextDepth, pos: pos - 1 };
    },
  );

const wordEndingAt = (code: string, end: number): string => {
  const start = follow(end, (pos) =>
    pos >= 0 && /[A-Za-z0-9_$]/.test(code[pos]!) ? pos - 1 : undefined,
  );
  return code.slice(start + 1, end + 1);
};

/** Whether the brace at `index` opens a function body: it follows `=>` or a
 *  function parameter list (with optional return type), never a control-flow
 *  header or an expression block. */
const opensFunctionBody = (code: string, index: number): boolean => {
  const prev = prevNonSpace(code, index - 1);
  if (prev < 0) return false;
  if (code[prev] === ">" && code[prev - 1] === "=") return true;
  const closeParen = findParameterListEnd(code, prev);
  if (closeParen < 0) return false;
  const openParen = matchingOpenParen(code, closeParen);
  const beforeParen = prevNonSpace(code, openParen - 1);
  if (beforeParen < 0) return false;
  const word = wordEndingAt(code, beforeParen);
  return word.length > 0
    ? !CONTROL_FLOW_KEYWORDS.has(word)
    : FUNCTION_HEAD_TAILS.has(code[beforeParen]!);
};

/** One scanner state: the open delimiters (each true when it opened a
 *  function body), how many of those are function bodies, and whether a
 *  braceless arrow body is open. */
type ScanState = {
  bodies: boolean[];
  functionDepth: number;
  inArrowBody: boolean;
};

/** The state after the code character at `index`: delimiters push and pop
 *  their scopes, a brace opens a function body when it follows a function
 *  header or `=>`, and a braceless arrow's body runs to the statement's `;`. */
const scanStateAfter = (
  code: string,
  index: number,
  state: ScanState,
): ScanState => {
  const char = code[index]!;
  if (isOpener(char)) {
    const body = char === "{" && opensFunctionBody(code, index);
    return {
      bodies: [...state.bodies, body],
      functionDepth: state.functionDepth + (body ? 1 : 0),
      inArrowBody: state.inArrowBody,
    };
  }
  if (isCloser(char)) {
    const closed = state.bodies.at(-1) === true;
    return {
      bodies: state.bodies.slice(0, -1),
      functionDepth: state.functionDepth - (closed ? 1 : 0),
      inArrowBody: state.inArrowBody,
    };
  }
  return {
    ...state,
    inArrowBody: arrowStateAfter(code, index, state.inArrowBody),
  };
};

/** Whether `callee` is called at the file's top level in comment-, string-,
 *  and regex-blanked `code`. Only a function body or braceless arrow suppresses
 *  the call; control-flow blocks and initialisers still run at module load. */
const hasModuleScopeCall = (code: string, callee: string): boolean =>
  iterateUntil<{ index: number; state: ScanState }, boolean>(
    {
      index: 0,
      state: { bodies: [], functionDepth: 0, inArrowBody: false },
    },
    ({ index, state }) => {
      if (index >= code.length) return { done: true, value: false };
      const nextState = scanStateAfter(code, index, state);
      if (
        nextState.functionDepth === 0 &&
        !nextState.inArrowBody &&
        callsCallee(code, index, callee)
      ) {
        return { done: true, value: true };
      }
      return { done: false, next: { index: index + 1, state: nextState } };
    },
  );

const registersGlobalHooks = (source: string): boolean => {
  const code = blankSpans(source, true);
  return (
    GLOBAL_HOOK_SOURCES.some((pattern) => pattern.test(code)) ||
    hasModuleScopeCall(code, WRAPPER_HOOK)
  );
};

/** True when a test file must run in its own isolate instead of a group. */
export const mustRunAlone = (source: string): boolean =>
  registersGlobalHooks(source) || source.includes(RUN_ALONE_MARKER);

/** Deal `items` round-robin into `groupCount` piles (sorted input stays
 * spread across piles, so no pile ends up with one directory's heavy files). */
export const shardRoundRobin = <T>(items: T[], groupCount: number): T[][] => {
  const count = Math.max(1, Math.min(groupCount, items.length));
  return range(1, count + 1).map((index) =>
    selectShard(items, { index, total: count }),
  );
};

/** The source of one generated group entry: an import per member file. */
export const renderGroupEntry = (importPaths: string[]): string =>
  `// Generated by scripts/test-groups.ts — do not edit, do not commit.\n${importPaths
    .map((path) => `import "${path}";`)
    .join("\n")}\n`;

export type TestGroupPlan = {
  /** Shards of files that share an isolate via a generated entry. */
  grouped: string[][];
  /** Files that keep their own isolate (global hooks or run-alone marker). */
  solo: string[];
};

/** Read each file once and pair it with whether it must run alone. */
export const classifyRunAlone = (
  paths: string[],
): Promise<{ path: string; runsAlone: boolean }[]> =>
  mapFileIo(async (path: string) => ({
    path,
    runsAlone: mustRunAlone(await Deno.readTextFile(path)),
  }))(paths);

/** Split test files into isolate-sharing shards and solo files. Pure. */
export const planTestGroups = (
  files: { path: string; runsAlone: boolean }[],
  groupCount: number,
): TestGroupPlan => {
  const groupable = files.filter((file) => !file.runsAlone);
  return {
    grouped: shardRoundRobin(
      groupable.map((file) => file.path),
      groupCount,
    ),
    solo: files.filter((file) => file.runsAlone).map((file) => file.path),
  };
};

/** Every test file under `root`/test, sorted for determinism. Throws if a
 * shared helper (a non-test .ts/.tsx file) registers global hooks: its
 * importers look groupable but would blow up the whole group at load, so the
 * helper must expose a setup function the test files call from their own
 * suites. */
export const collectTestFiles = async (root: string): Promise<string[]> => {
  const sources = await collectFiles(join(root, "test"), isSourcePath);
  for (const helper of sources.filter((path) => !isTestPath(path))) {
    const source = await Deno.readTextFile(helper);
    if (source.includes(CHILD_FIXTURE_MARKER)) continue;
    if (registersGlobalHooks(source)) {
      throw new Error(
        `${helper} is a shared test helper but registers a global BDD hook — ` +
          "export a setup function and call it from each test file's own suite instead",
      );
    }
  }
  for (const file of sources.filter(isTestPath)) {
    const code = blankSpans(await Deno.readTextFile(file), true);
    if (hasModuleScopeCall(code, WRAPPER_HOOK)) {
      throw new Error(
        `${file} calls useSetting at the top level. Call it inside the ` +
          "describe instead: a module-level call registers root hooks for " +
          "every test in the shared isolate, and the worker dies at shutdown.",
      );
    }
  }
  return sources.filter(isTestPath);
};

/**
 * How many groups to shard into: a few per test worker, so `--parallel`
 * (which runs one entry per worker at a time) always has entries queued and
 * an unlucky heavy shard cannot dominate the tail. A group entry shares one
 * isolate, whose coverage buffers and module graph grow with its file count,
 * so the count also rises with the file count to keep every group's isolate
 * inside the memory budget the coverage gate runs under.
 */
export const defaultGroupCount = (
  workers: number,
  fileCount?: number,
): number => {
  const byWorkers = Math.max(8, workers * 4);
  if (fileCount === undefined) return byWorkers;
  return Math.max(byWorkers, Math.ceil(fileCount / 40));
};

const testWorkerCount = (): number =>
  parseWorkerCount(Deno.env.get("DENO_JOBS"), navigator.hardwareConcurrency);

/** Swallow the two expected ways removing the groups dir can fail — already
 * gone, or still holding files someone else put there (Deno reports a
 * non-empty dir as a plain Error, so it is matched by message) — and rethrow
 * anything else, e.g. a permissions failure. */
export const rethrowUnlessLeftoverDir = (error: unknown): void => {
  if (error instanceof Deno.errors.NotFound) return;
  if (String(error).includes("Directory not empty")) return;
  throw error;
};

/** How an entry imports one of its members. Entries sit one level below the
 *  project root, so the specifier climbs out of the entries directory to the
 *  member's project-relative path — which keeps the project's import map
 *  applying to it, and is what lets a mutated module bind through its alias. */
export const groupEntryImport = (root: string, member: string): string =>
  `../${relative(root, isAbsolute(member) ? member : join(root, member))}`;

/**
 * Write one entry module per shard into the entries directory, naming each by
 * its index. Returns the entry paths to run and a cleanup that removes them.
 */
export const writeGroupEntries = async (
  root: string,
  shards: string[][],
  nameFor: (index: number) => string,
): Promise<{ cleanup: () => Promise<void>; paths: string[] }> => {
  const entriesDir = join(root, GROUPS_DIR);
  await Deno.mkdir(entriesDir, { recursive: true });
  const paths = await Promise.all(
    shards.map(async (members, index) => {
      const entry = join(entriesDir, nameFor(index));
      await Deno.writeTextFile(
        entry,
        renderGroupEntry(
          members.map((member) => groupEntryImport(root, member)),
        ),
      );
      return entry;
    }),
  );
  return {
    // Only an already-removed entry is expected; anything else must surface
    // rather than leave generated files behind silently.
    cleanup: async () => {
      for (const entry of paths) {
        await removeIfPresent(entry);
      }
    },
    paths,
  };
};

export type WrittenTestGroups = {
  /** Paths to hand to `deno test`: group entries plus solo files. */
  runArgs: string[];
  /** The real test files, for the progress bar's test-count estimate. */
  testFiles: string[];
  /** Remove the generated entries. */
  cleanup: () => Promise<void>;
};

export type TestShard = {
  readonly index: number;
  readonly total: number;
};

const SHARD_PATTERN = /^(\d+)\/(\d+)$/;

/** Parse a `1/4` shard specifier into a 1-based shard index and total. */
export const parseShard = (spec: string): TestShard => {
  const match = SHARD_PATTERN.exec(spec);
  if (!match) {
    throw new Error(
      `Invalid --shard value "${spec}": expected "<index>/<total>", such as "1/4".`,
    );
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (total < 1 || index < 1 || index > total) {
    throw new Error(
      `Invalid --shard value "${spec}": index must sit between 1 and total.`,
    );
  }
  return { index, total };
};

/** Select the items that belong to `shard` by round-robin position. */
export const selectShard = <T>(items: readonly T[], shard: TestShard): T[] =>
  items.filter((_, position) => position % shard.total === shard.index - 1);

/**
 * Plan and write the group entry files for a full-suite run. Entries import
 * their members with paths relative to GROUPS_DIR, so the project's import
 * map applies unchanged. When `shard` is given, only that shard's groups and
 * solo files are written and returned.
 */
export const writeTestGroups = async (
  root: string,
  groupCount?: number,
  shard?: TestShard,
): Promise<WrittenTestGroups> => {
  const paths = await collectTestFiles(root);
  const plan = planTestGroups(
    await classifyRunAlone(paths),
    groupCount ?? defaultGroupCount(testWorkerCount(), paths.length),
  );
  const grouped = shard ? selectShard(plan.grouped, shard) : plan.grouped;
  const solo = shard ? selectShard(plan.solo, shard) : plan.solo;

  const entries = await writeGroupEntries(
    root,
    grouped,
    (index) => `group-${index}.test.ts`,
  );

  return {
    cleanup: async () => {
      await entries.cleanup();
      await Deno.remove(join(root, GROUPS_DIR)).catch(rethrowUnlessLeftoverDir);
    },
    runArgs: [...entries.paths, ...solo],
    testFiles: shard ? [...grouped.flat(), ...solo] : paths,
  };
};
