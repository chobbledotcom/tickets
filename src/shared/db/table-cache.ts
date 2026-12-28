/**
 * A cache of rows that a table holds. The client clears the cache on a write
 * to the table, or to a table in `dependsOn` whose triggers feed it. No write
 * path clears it by hand. The cache stats count its entries.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { cachedReadPart, pageRows } from "#db/fill-together.ts";
import { createKeyedCache, type KeyedCache } from "#db/keyed-cache.ts";
import { readRows } from "#db/read.ts";
import { allRowsByIdQuery } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import type { ColumnOf, Node, Query } from "#db/select/shape.ts";
import type {
  DecodedRowOf,
  TableHandle,
  TableName,
} from "#db/select/tables.ts";
import type { Read } from "#db/sql.ts";
import type { CollectionCache } from "#fp";
import {
  type DependsOnEntry,
  registerCache,
  registerDependencies,
} from "#shared/cache-registry.ts";
import { requestCache } from "#shared/request-cache.ts";

const SLUGGED_CACHE_TTL_MS = 30_000;

/** Read one cached row by its plaintext key, hashed through the blind index. */
export const byHashedKey =
  <Row>(cache: Pick<KeyedCache<Row>, "getByKey">) =>
  async (plaintext: string): Promise<Row | null> =>
    cache.getByKey(await hmacHash(plaintext));

/** A row cache keyed by id and by its slug blind index. The two public
 *  catalog caches (groups and categories) share this shape. */
export const sluggedRowCache = <Name extends "categories" | "groups">(
  table: TableHandle<Name>,
): KeyedCache<DecodedRowOf<Name>> => {
  const slugged = (row: DecodedRowOf<Name>) =>
    row as DecodedRowOf<"categories"> | DecodedRowOf<"groups">;
  return tableCache(
    table,
    createKeyedCache<DecodedRowOf<Name>>({
      allPart: () => pageRows(allRowsByIdQuery(table)),
      idOf: (row) => slugged(row).id,
      keyOf: (row) => slugged(row).slugIndex,
      ttlMs: SLUGGED_CACHE_TTL_MS,
    }),
  );
};

/** What a cache must give for the registry to clear it and count it. */
type ClearableCache = Pick<CollectionCache<unknown>, "invalidate" | "size">;

/** Register `cache` against `table` and the tables in `dependsOn`. A
 *  `whenColumns` entry clears the cache on an update of those columns only.
 *  An insert and a delete always clear it. */
export const tableCache = <Cache extends ClearableCache>(
  table: TableHandle<string>,
  cache: Cache,
  dependsOn: readonly DependsOnEntry[] = [],
): Cache => {
  registerCache(() => ({ entries: cache.size(), name: table.name }));
  registerDependencies(table.name, dependsOn, cache.invalidate);
  return cache;
};

/** The rows that `read` picks from the table, cached for the request. */
export const requestCachedRows = <Name extends TableName, Row>(
  table: TableHandle<Name>,
  read: (rows: Query<Node<Name>>) => Read<Row>,
) =>
  tableCache(
    table,
    requestCache(() => readRows(read(from<Name>(table)))),
  );

/** Every column of every row of the table, in the order of `columns`, cached
 *  for the request. */
export const requestCachedTable = <Name extends TableName>(
  table: TableHandle<Name>,
  ...columns: readonly ColumnOf<Node<Name>>[]
) => {
  const rows = from<Name>(table)
    .sortedBy(...columns)
    .everyColumn();
  const cache = requestCachedRows(table, () => rows);
  return { cache, part: () => cachedReadPart(rows, cache) };
};
