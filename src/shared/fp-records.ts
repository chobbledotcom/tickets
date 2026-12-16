// effects: pure
/**
 * Small curried helpers that make or reshape one value: kept out of `fp.ts`
 * so that file stays under the file-length budget.
 */

import { groupToMap } from "#fp";
import { firstOf } from "#shared/required-value.ts";

/** A function that always throws an error with `message`. */
export const refusalOf = (message: string) => (): never => {
  throw new Error(message);
};

/** A copy of a record with one key left out. */
export const withoutKey =
  <Key extends string>(key: Key) =>
  <Row extends Record<Key, unknown>>(row: Row): Omit<Row, Key> => {
    const { [key]: _dropped, ...rest } = row;
    return rest;
  };

/** A copy of a record with every key of a set left out. */
export const withoutKeys =
  (keys: ReadonlySet<string>) =>
  (row: object): Record<string, unknown> =>
    Object.fromEntries(Object.entries(row).filter(([key]) => !keys.has(key)));

/** The ids of the items, as a set to test membership against. */
export const idSet = <Id>(items: Iterable<{ readonly id: Id }>): Set<Id> =>
  new Set(Array.from(items, (item) => item.id));

/** Group rows by `keyOf` and include an entry for every requested key,
 * defaulting absent keys to empty arrays. */
export const groupToMapForKeys =
  <T, K, V>(
    keys: readonly K[],
    keyOf: (row: T) => K,
    valueFrom: (row: T) => V,
  ) =>
  (rows: readonly T[]): Map<K, V[]> => {
    const grouped = groupToMap(keyOf, valueFrom)(rows);
    return new Map(keys.map((key) => [key, grouped.get(key) ?? []]));
  };

/** Deduplicate `ids` and short-circuit to an empty Map when none are given. */
export const loadByUniqueIds = <Id, Value>(
  ids: readonly Id[],
  load: (uniqueIds: Id[]) => Promise<Map<Id, Value>>,
): Promise<Map<Id, Value>> => {
  const uniqueIds = [...new Set(ids)];
  return uniqueIds.length === 0 ? Promise.resolve(new Map()) : load(uniqueIds);
};

/** Group `rows` by `keyOf` and transform each non-empty group with its key,
 * first row, and full row list. */
export const mapGroupedRows = <T, K, R>(
  rows: readonly T[],
  keyOf: (row: T) => K,
  build: (key: K, first: T, groupRows: T[]) => R,
): R[] =>
  [...Map.groupBy(rows, (row) => keyOf(row))].map(([key, groupRows]) => {
    const [first] = firstOf(groupRows, "Grouped rows unexpectedly empty");
    return build(key, first, groupRows);
  });
