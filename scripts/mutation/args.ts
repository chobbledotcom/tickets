/**
 * Pure command-line parsing for `deno task mutation`.
 *
 * This module has no IO — it turns a raw `string[]` of arguments into a
 * validated `ParsedArgs`, recording the first misuse it finds in `error`. The
 * thin CLI shell (`scripts/mutation.ts`) does the glob expansion and running.
 */

import { iterateUntil } from "#fp";

/** How long a whole run may take before it is called stuck. Generous on
 *  purpose: this is a guard against a mutant that hangs the tests, not a
 *  performance budget, and it never decides a mutant either way. */
export const DEFAULT_DEADLINE = 60 * 60_000;

export interface ParsedArgs {
  batchJobs?: number;
  deadline: number;
  error: string | null;
  exhaustive: boolean;
  help: boolean;
  sources: string[];
  tests: string[];
  useHarness: boolean;
}

/** The fields of `T` whose value is `V`, with `null` and `undefined` ignored:
 *  derived from the type, so a new flag field joins the right setter union
 *  without a hand-edited copy. */
type FieldsOfType<T, V> = {
  [Field in keyof T]-?: NonNullable<T[Field]> extends V ? Field : never;
}[keyof T];

/** A standalone flag: sets one boolean field on `parsed`. */
const setBooleanFlag =
  (field: FieldsOfType<ParsedArgs, boolean>) =>
  (parsed: ParsedArgs): ParsedArgs => ({ ...parsed, [field]: true });

/** Flags that stand alone; each just flips a field on `parsed`. */
const BOOLEAN_FLAGS = new Map<string, (parsed: ParsedArgs) => ParsedArgs>([
  ["--exhaustive", setBooleanFlag("exhaustive")],
  ["--harness", setBooleanFlag("useHarness")],
  ["-h", setBooleanFlag("help")],
  ["--help", setBooleanFlag("help")],
]);

/**
 * A blank token is not a valid number — `Number("")` and `Number(" ")` are both
 * `0`, which would silently accept `--deadline ""` as a zero deadline. Turn a
 * blank into NaN so the numeric validation rejects it with a clear message.
 */
const toNumber = (value: string): number =>
  value.trim() === "" ? Number.NaN : Number(value);

/** A value flag: records the parsed number on one field of `parsed`. */
const setNumberFlag =
  (field: FieldsOfType<ParsedArgs, number>) =>
  (parsed: ParsedArgs, value: string): ParsedArgs => ({
    ...parsed,
    [field]: toNumber(value),
  });

/** Flags that take a value; each records that value on `parsed`. */
const VALUE_FLAGS = new Map<
  string,
  (parsed: ParsedArgs, value: string) => ParsedArgs
>([
  ["--jobs", setNumberFlag("batchJobs")],
  [
    "--source",
    (parsed, value) => ({ ...parsed, sources: [...parsed.sources, value] }),
  ],
  [
    "--test",
    (parsed, value) => ({ ...parsed, tests: [...parsed.tests, value] }),
  ],
  ["--deadline", setNumberFlag("deadline")],
]);

/** True for any recognised flag — so one option can't be read as another's value. */
const isKnownFlag = (token: string): boolean =>
  BOOLEAN_FLAGS.has(token) || VALUE_FLAGS.has(token);

interface ParseState {
  index: number;
  parsed: ParsedArgs;
  positional: string[];
}

/**
 * Apply a single argument to `state` (or collect it as positional), advancing
 * past `next` as well when it consumed `next` as a value flag's argument. A
 * value flag whose next token is missing OR is itself another option (e.g.
 * `--source --test`) is a usage error, not a silent swallow — otherwise it
 * would surface later as a misleading "no files matched" glob error.
 */
const applyArg = (
  state: ParseState,
  arg: string,
  next: string | undefined,
): ParseState => {
  const setBoolean = BOOLEAN_FLAGS.get(arg);
  if (setBoolean !== undefined) {
    return {
      ...state,
      index: state.index + 1,
      parsed: setBoolean(state.parsed),
    };
  }
  const applyValue = VALUE_FLAGS.get(arg);
  if (applyValue === undefined) {
    return {
      ...state,
      index: state.index + 1,
      positional: [...state.positional, arg],
    };
  }
  if (next === undefined || isKnownFlag(next)) {
    return {
      ...state,
      index: state.index + 1,
      parsed: {
        ...state.parsed,
        error: state.parsed.error ?? `Missing value for ${arg}.`,
      },
    };
  }
  return {
    ...state,
    index: state.index + 2,
    parsed: applyValue(state.parsed, next),
  };
};

/** Fold positional arguments into `parsed`, recording an error on misuse. */
const applyPositionals = (
  parsed: ParsedArgs,
  positional: string[],
): ParsedArgs => {
  const usedFlagForm = parsed.sources.length > 0 || parsed.tests.length > 0;
  if (usedFlagForm) {
    // Flag-form was used: positionals are not part of the grammar. Any leftover
    // means a glob expanded past the single value --source/--test consumed
    // (e.g. `--source src/*.ts` → src/a.ts src/b.ts …), which would silently
    // narrow the run. Reject rather than drop the extras.
    if (positional.length === 0) return parsed;
    const stray = positional.join(", ");
    // Keep any earlier missing-value error from applyArg: it is the more
    // useful diagnosis.
    return {
      ...parsed,
      error:
        parsed.error ??
        `Unexpected positional argument(s) alongside --source/--test: ${stray}. ` +
          "A glob likely expanded to multiple files — quote it " +
          `(e.g. --source 'src/shared/forms/*.ts') or pass repeated --source/--test flags.`,
    };
  }
  const error =
    positional.length > 2
      ? (parsed.error ??
        `Too many positional arguments (${positional.length}). Quote your globs ` +
          `so the shell can't expand them — e.g. 'src/shared/forms/definition.ts' ` +
          `'test/shared/forms/definition/*.test.ts' — or pass repeated ` +
          "--source/--test flags.")
      : parsed.error;
  return {
    ...parsed,
    error,
    sources: positional.slice(0, 1),
    tests: positional.slice(1, 2),
  };
};

/** Validate the parsed numeric options, recording the first error found. */
const validateNumericArgs = (parsed: ParsedArgs): ParsedArgs => {
  const deadlineError =
    !Number.isFinite(parsed.deadline) || parsed.deadline <= 0
      ? "Invalid --deadline: expected a positive number of milliseconds."
      : null;
  const invalidJobs =
    parsed.batchJobs !== undefined &&
    (!Number.isInteger(parsed.batchJobs) || parsed.batchJobs <= 0);
  const jobsError = invalidJobs
    ? "Invalid --jobs: expected a positive integer."
    : null;
  return {
    ...parsed,
    error: parsed.error ?? deadlineError ?? jobsError,
  };
};

export const parseArgs = (args: string[]): ParsedArgs => {
  const initial: ParseState = {
    index: 0,
    parsed: {
      deadline: DEFAULT_DEADLINE,
      error: null,
      exhaustive: false,
      help: false,
      sources: [],
      tests: [],
      useHarness: false,
    },
    positional: [],
  };
  const { parsed, positional } = iterateUntil(initial, (state) => {
    const arg = args[state.index];
    return arg === undefined
      ? { done: true, value: state }
      : { done: false, next: applyArg(state, arg, args[state.index + 1]) };
  });
  return validateNumericArgs(applyPositionals(parsed, positional));
};
