import { identity } from "#fp";
import { firstDuplicateBy } from "#scripts/fp.ts";

/** Refuse a list that holds a repeated value, through the caller's error. */
export const ensureUnique = <T>(
  values: readonly T[],
  error: (value: T) => Error,
): void => {
  const repeated = firstDuplicateBy<T, T>(identity)(values);
  if (repeated !== undefined) throw error(repeated);
};
