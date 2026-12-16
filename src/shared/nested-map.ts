// effects: pure
import { groupToMap } from "#fp";
import { mapMapValues } from "#shared/fp-records.ts";

/** Group rows into a map of maps. The outer key picks the group of a row, and
 * the row gives its inner key and value. A repeated inner key keeps the last
 * value. */
export const groupToNestedMap =
  <T, K, InnerKey, V>(
    keyOf: (row: T) => K,
    entryFrom: (row: T) => readonly [InnerKey, V],
  ) =>
  (rows: readonly T[]): Map<K, Map<InnerKey, V>> =>
    mapMapValues(
      groupToMap(keyOf, entryFrom)(rows),
      (entries) => new Map(entries),
    );
