/**
 * Pure command-line parsing for `deno task mutation`.
 *
 * This module has no IO — it turns a raw `string[]` of arguments into a
 * validated `ParsedArgs`, recording the first misuse it finds in `error`. The
 * thin CLI shell (`scripts/mutation.ts`) does the glob expansion and running.
 */

import * as v from "valibot";
import { groupToMap } from "#fp";
import { unfold } from "#scripts/fp.ts";
import { validatorFor } from "#shared/validation/parse.ts";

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
const BOOLEAN_FLAGS: ReadonlyMap<string, (parsed: ParsedArgs) => ParsedArgs> =
  new Map(
    Object.entries({
      "--exhaustive": setBooleanFlag("exhaustive"),
      "--harness": setBooleanFlag("useHarness"),
      "--help": setBooleanFlag("help"),
      "-h": setBooleanFlag("help"),
    } as const satisfies Record<string, (parsed: ParsedArgs) => ParsedArgs>),
  );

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
  (value: string) =>
  (parsed: ParsedArgs): ParsedArgs => ({
    ...parsed,
    [field]: toNumber(value),
  });

type ListStep = { kind: "positional" | "source" | "test"; value: string };

type ArgStep =
  | { apply: (parsed: ParsedArgs) => ParsedArgs; kind: "option" }
  | ListStep;

const optionStep = (apply: (parsed: ParsedArgs) => ParsedArgs): ArgStep => ({
  apply,
  kind: "option",
});

/** Flags that take a value; each produces one parsed argument step. */
const VALUE_FLAGS: ReadonlyMap<string, (value: string) => ArgStep> = new Map(
  Object.entries({
    "--deadline": (value) => optionStep(setNumberFlag("deadline")(value)),
    "--jobs": (value) => optionStep(setNumberFlag("batchJobs")(value)),
    "--source": (value) => ({ kind: "source", value }),
    "--test": (value) => ({ kind: "test", value }),
  } as const satisfies Record<string, (value: string) => ArgStep>),
);

/** True for any recognised flag — so one option can't be read as another's value. */
const isKnownFlag = (token: string): boolean =>
  BOOLEAN_FLAGS.has(token) || VALUE_FLAGS.has(token);

/**
 * Parse one argument token (and its following value when it consumes one). A
 * value flag whose next token is missing OR is itself another option (e.g.
 * `--source --test`) is a usage error, not a silent swallow — otherwise it
 * would surface later as a misleading "no files matched" glob error.
 */
const readStep = (
  index: number,
  arg: string,
  next: string | undefined,
): { next: number; value: ArgStep } => {
  const setBoolean = BOOLEAN_FLAGS.get(arg);
  if (setBoolean !== undefined) {
    return { next: index + 1, value: optionStep(setBoolean) };
  }
  const readValue = VALUE_FLAGS.get(arg);
  if (readValue === undefined) {
    return { next: index + 1, value: { kind: "positional", value: arg } };
  }
  if (next === undefined || isKnownFlag(next)) {
    return {
      next: index + 1,
      value: optionStep((parsed) => ({
        ...parsed,
        error: parsed.error ?? `Missing value for ${arg}.`,
      })),
    };
  }
  return { next: index + 2, value: readValue(next) };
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

const DEADLINE_ERROR =
  "Invalid --deadline: expected a positive number of milliseconds.";
const JOBS_ERROR = "Invalid --jobs: expected a positive integer.";

const DeadlineSchema = v.pipe(
  v.number(DEADLINE_ERROR),
  v.finite(DEADLINE_ERROR),
  v.gtValue(0, DEADLINE_ERROR),
);

const JobsSchema = v.optional(
  v.pipe(
    v.number(JOBS_ERROR),
    v.integer(JOBS_ERROR),
    v.minValue(1, JOBS_ERROR),
  ),
);

const validateDeadline = validatorFor(DeadlineSchema);
const validateJobs = validatorFor(JobsSchema);

/** Validate the parsed numeric options, recording the first error found. */
const validateNumericArgs = (parsed: ParsedArgs): ParsedArgs => ({
  ...parsed,
  error:
    parsed.error ??
    validateDeadline(parsed.deadline) ??
    validateJobs(parsed.batchJobs),
});

export const parseArgs = (args: string[]): ParsedArgs => {
  const steps = unfold(0, (index) => {
    const arg = args[index];
    return arg === undefined ? null : readStep(index, arg, args[index + 1]);
  });
  const lists = groupToMap(
    (step: ListStep) => step.kind,
    (step: ListStep) => step.value,
  )(steps.filter((step): step is ListStep => step.kind !== "option"));
  const initial: ParsedArgs = {
    deadline: DEFAULT_DEADLINE,
    error: null,
    exhaustive: false,
    help: false,
    sources: lists.get("source") ?? [],
    tests: lists.get("test") ?? [],
    useHarness: false,
  };
  const parsed = steps.reduce(
    (acc, step) => (step.kind === "option" ? step.apply(acc) : acc),
    initial,
  );
  return validateNumericArgs(
    applyPositionals(parsed, lists.get("positional") ?? []),
  );
};
