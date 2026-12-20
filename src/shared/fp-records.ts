// effects: pure
/**
 * Small curried helpers that make or reshape one value: kept out of `fp.ts`
 * so that file stays under the file-length budget.
 */

import { groupToMap } from "#fp";
import { mapWithState } from "#shared/fp-cells.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";

/** A function that always throws an error with `message`. */
export const refusalOf = (message: string) => (): never => {
  throw new Error(message);
};

/** Restrict an external name to the own keys of a fixed table. */
export const ownNameOf =
  <Key extends string>(table: Readonly<Record<Key, unknown>>) =>
  (name: string): name is Key =>
    Object.hasOwn(table, name);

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

/** Group rows by `keyOf`, fold each group, and include an entry for every
 * requested key (defaulting absent keys to `foldGroup([])`). */
export const foldGroupedForKeys =
  <T, K, R>(
    keys: readonly K[],
    keyOf: (row: T) => K,
    foldGroup: (groupRows: T[]) => R,
  ) =>
  (rows: readonly T[]): Map<K, R> => {
    const grouped = Map.groupBy(rows, (row) => keyOf(row));
    return new Map(keys.map((key) => [key, foldGroup(grouped.get(key) ?? [])]));
  };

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

/** Build a new Map by transforming each entry's value in iteration order. */
export const mapMapValues = <K, V, U>(
  map: ReadonlyMap<K, V>,
  transform: (value: V, key: K) => U,
): Map<K, U> =>
  new Map(Array.from(map, ([key, value]) => [key, transform(value, key)]));

/** Index `items` by `keyOf`. Drops entries whose value is undefined. */
export const mapDefinedBy = <T, K, V>(
  items: readonly T[],
  keyOf: (item: T) => K,
  valueFrom: (item: T) => V | undefined,
): Map<K, V> =>
  new Map(
    items.flatMap((item): [K, V][] => {
      const value = valueFrom(item);
      return value === undefined ? [] : [[keyOf(item), value]];
    }),
  );

/** Split `keys` into cached hits and uncached misses via `lookup`. */
export const partitionCached = <K, V>(
  keys: readonly K[],
  lookup: (key: K) => V | undefined,
): { hits: Map<K, V>; missing: K[] } => {
  const hits = mapDefinedBy(keys, (key) => key, lookup);
  return { hits, missing: keys.filter((key) => !hits.has(key)) };
};

/** Replace each item matching `matches` with `combine(item, replacement)`
 * drawn in order from `replacements`. Other items stay untouched. */
export const replaceMatching = <Item, Replacement>(
  items: readonly Item[],
  matches: (item: Item) => boolean,
  replacements: readonly Replacement[],
  combine: (item: Item, replacement: Replacement) => Item,
  missingMessage: string,
): Item[] =>
  mapWithState(items, 0, (next, item) =>
    matches(item)
      ? [
          next + 1,
          combine(item, requireValue(replacements[next], missingMessage)),
        ]
      : [next, item],
  );
