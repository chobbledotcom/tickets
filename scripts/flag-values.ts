/**
 * Splitting one repeated flag and its values out of a command line.
 */

import { iterateUntil } from "#fp";

type SplitState = {
  index: number;
  rest: string[];
  values: (string | undefined)[];
};

/** Split argv into the given flag's values and everything else. A flag at the
 * end with nothing after it yields undefined, for the caller to refuse with
 * its own words. */
export const splitFlagValues = (
  args: string[],
  flag: string,
): { rest: string[]; values: (string | undefined)[] } =>
  iterateUntil<SplitState, { rest: string[]; values: (string | undefined)[] }>(
    { index: 0, rest: [], values: [] },
    ({ index, rest, values }) => {
      if (index >= args.length) return { done: true, value: { rest, values } };
      const current = args[index]!;
      return current === flag
        ? {
            done: false,
            next: {
              index: index + 2,
              rest,
              values: [...values, args[index + 1]],
            },
          }
        : {
            done: false,
            next: { index: index + 1, rest: [...rest, current], values },
          };
    },
  );
