/**
 * Splitting one repeated flag and its values out of a command line.
 */

import { partition } from "#fp";
import { unfold } from "#scripts/fp.ts";

type SplitEntry = { isFlag: boolean; value: string | undefined };

/** Split argv into the given flag's values and everything else. A flag at the
 * end with nothing after it yields undefined, for the caller to refuse with
 * its own words. */
export const splitFlagValues = (
  args: string[],
  flag: string,
): { rest: string[]; values: (string | undefined)[] } => {
  const entries = unfold<number, SplitEntry>(0, (index) => {
    if (index >= args.length) return null;
    const current = args[index]!;
    return current === flag
      ? { next: index + 2, value: { isFlag: true, value: args[index + 1] } }
      : { next: index + 1, value: { isFlag: false, value: current } };
  });
  const [flagged, kept] = partition((entry: SplitEntry) => entry.isFlag)(
    entries,
  );
  return {
    rest: kept.map((entry) => entry.value!),
    values: flagged.map((entry) => entry.value),
  };
};

/** Require a flag value to be present and not another `--` option. */
export const validateFlagValue = (
  value: string | undefined,
  message: string,
): string => {
  if (!value || value.startsWith("--")) throw new Error(message);
  return value;
};

/** Split argv on `flag`, requiring every occurrence to carry a non-flag value. */
export const requireFlagValues = (
  args: string[],
  flag: string,
  message: string,
): { rest: string[]; values: string[] } => {
  const { rest, values } = splitFlagValues(args, flag);
  return {
    rest,
    values: values.map((value) => validateFlagValue(value, message)),
  };
};
