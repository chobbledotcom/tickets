// effects: pure
import { isNullish } from "#fp";

/** Return a required value or fail with its domain-specific error. */
export const requireValue = <T>(
  value: T | null | undefined,
  message: string,
): T => {
  if (isNullish(value)) throw new Error(message);
  return value;
};

/** The first item and the rest, or a throw with the domain-specific error. */
export const firstOf = <Item>(
  items: readonly Item[],
  message: string,
): [Item, ...Item[]] => {
  const [first, ...rest] = items;
  return [requireValue(first, message), ...rest];
};

/** Return the element at `index` or fail with the domain-specific error. */
export const itemAt = <Item>(
  items: readonly Item[],
  index: number,
  message: string,
): Item => requireValue(items[index], message);
