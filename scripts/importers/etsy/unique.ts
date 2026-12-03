/** The first value that appears more than once, or undefined when every value
 *  is different. */
const repeatedValue = <T>(values: readonly T[]): T | undefined =>
  values.find((value, index) => values.indexOf(value) !== index);

/** Refuse a list that holds a repeated value, through the caller's error. */
export const ensureUnique = <T>(
  values: readonly T[],
  error: (value: T) => Error,
): void => {
  const repeated = repeatedValue(values);
  if (repeated !== undefined) throw error(repeated);
};
