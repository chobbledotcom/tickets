/**
 * A "side" is one direction through a link table: `keyColumn` is the record you
 * already have, `valueColumn` is the ids you want. Declare one per direction
 * the module uses.
 *
 * When both columns name the same kind of record, declare the two sides
 * together with {@link selfLinkTableSides}, which answers both directions from
 * one read.
 */

import { execute, executeBatch, type TxScope } from "#db/client.ts";
import {
  fillRows,
  type PagePart,
  projectPageRows,
  projectPart,
} from "#db/fill-together.ts";
import { queryAllOn } from "#db/on-tx.ts";
import {
  type IdFilter,
  idFilterSql,
  wholeCondition,
} from "#db/select/expression.ts";
import type { TableHandle, TableName } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlCommas,
  sqlJoin,
  sqlList,
  sqlName,
  sqlRows,
  typedSql,
} from "#db/sql.ts";
import { type ColumnName, columnSql, deleteFrom } from "#db/write.ts";
import { groupToMap, requiredMapValue, unique } from "#fp";
import { registerTableInvalidation } from "#shared/cache-registry.ts";
import { groupToMapForKeys, mapMapValues } from "#shared/fp-records.ts";
import { requestBatchCache } from "#shared/request-cache.ts";
import { requireValue } from "#shared/required-value.ts";

/** A link write run on a caller's open write transaction. */
type TxIdsWrite = (
  tx: TxScope,
  keyId: number,
  ids: readonly number[],
) => Promise<void>;

export type LinkTableSide = LinkReader & {
  /** Remember link answers already read by another batched query. */
  primeLinks: (idsByKey: ReadonlyMap<number, readonly number[]>) => void;
  /** Remember subquery link answers for every known key, seeding empty lists,
   * and return the padded map. */
  primeForKeys: (
    keys: readonly number[],
    found: ReadonlyMap<number, readonly number[]>,
  ) => Map<number, number[]>;
  /** The statement that copies all links from one key to another. A duplicate
   * runs it with its own writes, so the new record keeps its links
   * atomically. */
  copyLinksStatement: (sourceKeyId: number, newKeyId: number) => SqlStatement;
  /** The linked ids for a key, ascending. An optional transaction reads
   * through it, including the transaction's own earlier writes. */
  getIds: (keyId: number, tx?: TxScope) => Promise<number[]>;
  idsByKeyPart: (ids: IdFilter) => PagePart<Map<number, number[]>>;
  idsPart: (keyId: number) => PagePart<number[]>;
  /** Remove every row for this key (used before deleting the record). */
  removeAll: (keyId: number) => Promise<void>;
  /** Replace a key's linked set with exactly `ids` (deduped): delete the key's
   * rows, then insert the new ones. The delete and the insert run as a single
   * batch, so a failure never leaves a partial set. */
  setIds: (keyId: number, ids: readonly number[]) => Promise<void>;
  /** Like {@link LinkTableSide.setIds} but run on an existing write
   * transaction, so the links commit atomically with the caller's row write. */
  setIdsTx: TxIdsWrite;
  setIdsByKeysTx: (
    tx: TxScope,
    idsByKey: ReadonlyMap<number, readonly number[]>,
  ) => Promise<void>;
};

/** The columns that hold one word on every row of a side, by field name. A
 * table that links several kinds of record pins the kind of its key. */
type PinnedWords = Readonly<Record<string, string>>;

/** The pinned columns as SQL: each column, and the word it holds. */
type Pinned = readonly (readonly [column: SqlStatement, word: string])[];

const pinnedOf = (words: PinnedWords): Pinned =>
  Object.entries(words).map(
    ([field, word]) => [columnSql(field), word] as const,
  );

const AND = sql` AND `;

/** A test, then one test for each pinned word. */
const withPinnedTests = (
  test: SqlStatement,
  pinned: Pinned,
): SqlStatement[] => [
  test,
  ...pinned.map(([column, word]) => sql`${column} = ${word}`),
];

/** A condition that also keeps only the rows with every pinned word. */
const alsoPinned = (condition: SqlStatement, pinned: Pinned): SqlStatement =>
  sqlJoin(withPinnedTests(condition, pinned), AND);

/** A link read keeps its own invalidation and primary policy in a shared batch. */
const linkReader = <Entry>(
  table: string,
  statement: (ids: IdFilter) => RowsStatement<LinkRow>,
  group: (ids: readonly number[], rows: LinkRow[]) => Map<number, Entry>,
  groupFromRows: (rows: LinkRow[]) => Map<number, Entry>,
  shared?: LinkReader<Entry>,
): LinkReader<Entry> => {
  const fetch = async (ids: readonly number[], tx?: TxScope) => {
    if (ids.length === 0) return new Map<number, Entry>();
    return group(ids, await queryAllOn(statement(ids), tx));
  };

  const ownReader = (): LinkReader<Entry> => {
    const cache = requestBatchCache(fetch);
    registerTableInvalidation([table], cache.invalidate);
    const byKeysPart = (ids: IdFilter): PagePart<Map<number, Entry>> => {
      if ("sql" in ids) {
        return projectPageRows(
          statement(ids),
          groupFromRows,
          cache.needsPrimary,
        );
      }
      const plan = cache.planBatch(ids);
      if (plan.cached) {
        return { reads: [], rows: plan.result };
      }
      const { missing, prime, result } = plan;
      return {
        reads: [
          fillRows(
            statement(missing),
            (rows) => prime(group(missing, rows)),
            cache.needsPrimary,
          ),
        ],
        rows: result,
      };
    };
    return {
      byKeysPart,
      getIdsByKeys: cache.getMany,
      needsPrimary: cache.needsPrimary,
      prime: cache.prime,
    };
  };

  // A transaction bypasses the shared cache and reads only the requested side.
  const reader = shared ?? ownReader();
  const prime = reader.prime;
  return {
    byKeysPart: reader.byKeysPart,
    getIdsByKeys: (ids, tx) => (tx ? fetch(ids, tx) : reader.getIdsByKeys(ids)),
    needsPrimary: reader.needsPrimary,
    ...(prime ? { prime } : {}),
  };
};

/** Rows of one link table, as the two id columns this module works in. */
type LinkRow = { key_id: number; value_id: number };

/** A link table's rows as the two id columns this module works in, kept by
 * `condition`, ordered by key then value. */
const linkRowsStatement = (
  table: string,
  keyColumn: string,
  valueColumn: string,
  condition: SqlStatement,
): RowsStatement<LinkRow> => {
  const key = columnSql(keyColumn);
  const value = columnSql(valueColumn);
  return typedSql(sql`SELECT ${key} AS key_id, ${value} AS value_id
          FROM ${sqlName(table)}
         WHERE ${condition}
         ORDER BY ${key}, ${value}`);
};

/** One side's by-key read as a single statement: the one query both readers
 * run, so the bare per-request reader and the transaction reader cannot
 * drift. */
const byKeysStatement = (
  table: string,
  keyColumn: string,
  valueColumn: string,
  keyIds: IdFilter,
  pinned: Pinned,
): RowsStatement<LinkRow> =>
  linkRowsStatement(
    table,
    keyColumn,
    valueColumn,
    alsoPinned(
      sql`${columnSql(keyColumn)} IN (${idFilterSql(keyIds)})`,
      pinned,
    ),
  );

const groupLinkDirection = (
  fromColumn: keyof LinkRow,
  toColumn: keyof LinkRow,
) =>
  groupToMap(
    (row: LinkRow) => row[fromColumn],
    (row) => row[toColumn],
  );

/** Bucket link rows under their key. Every requested key comes back, including
 * keys with no rows, which stay empty lists. */
const rowsToIdsByKeys = (
  keyIds: readonly number[],
  rows: LinkRow[],
): Map<number, number[]> =>
  groupToMapForKeys(
    keyIds,
    (row: LinkRow) => row.key_id,
    (row) => row.value_id,
  )(rows);

/** Every key comes back, even when it has no links. */
type ReadIdsByKeys<Entry> = (
  ids: readonly number[],
  tx?: TxScope,
) => Promise<Map<number, Entry>>;

type LinkReader<Entry = number[]> = {
  byKeysPart: (ids: IdFilter) => PagePart<Map<number, Entry>>;
  needsPrimary: () => boolean;
  getIdsByKeys: ReadIdsByKeys<Entry>;
  prime?: (entries: ReadonlyMap<number, Entry>) => void;
};

/** A build over a link table, its key column, and its value column. */
type OverLinkTable<Built, Extra extends unknown[] = []> = <
  Name extends TableName,
>(
  handle: TableHandle<Name>,
  keyColumn: ColumnName<Name>,
  valueColumn: ColumnName<Name>,
  ...extra: Extra
) => Built;

/** What a side can say beyond its two columns. */
type SideOptions = Readonly<{
  /** The columns that hold one word on every row of this side. */
  pinned?: PinnedWords;
  /** A reader that another side shares, in place of this side's own query. */
  reader?: LinkReader;
}>;

/** Build the helpers for one direction through a link table. */
export const linkTableSide: OverLinkTable<
  LinkTableSide,
  [options?: SideOptions]
> = (handle, keyColumn, valueColumn, options = {}) => {
  const table = handle.name;
  const linkTable = sqlName(table);
  const key = columnSql(keyColumn);
  const value = columnSql(valueColumn);
  const pinned = pinnedOf(options.pinned ?? {});
  const pinnedWords = pinned.map(([, word]) => word);
  const columns = sqlCommas([...pinned.map(([column]) => column), key, value]);
  const byKeys = (ids: IdFilter) =>
    byKeysStatement(table, keyColumn, valueColumn, ids, pinned);
  const groupSideFromRows = (rows: LinkRow[]) =>
    groupLinkDirection("key_id", "value_id")(rows);
  const reader = linkReader(
    table,
    byKeys,
    rowsToIdsByKeys,
    groupSideFromRows,
    options.reader,
  );

  const clearStatement = (ids: readonly number[]): SqlStatement =>
    deleteFrom(handle).where(() =>
      withPinnedTests(sql`${key} IN (${sqlList(ids)})`, pinned).map(
        wholeCondition,
      ),
    );

  const replaceStatements = (
    entries: [number, readonly number[]][],
  ): SqlStatement[] => {
    const rows = entries.flatMap(([keyId, ids]) =>
      Array.from(new Set(ids), (id) => [...pinnedWords, keyId, id]),
    );
    return [
      clearStatement(entries.map(([keyId]) => keyId)),
      ...(rows.length
        ? [sql`INSERT INTO ${linkTable} (${columns}) VALUES ${sqlRows(rows)}`]
        : []),
    ];
  };

  const primer = reader.prime;
  const linkSide: LinkTableSide = {
    ...reader,
    copyLinksStatement: (sourceKeyId, newKeyId) =>
      sql`INSERT INTO ${linkTable} (${columns})
            SELECT ${sqlCommas([
              ...pinnedWords.map((word) => sql`${word}`),
              sql`${newKeyId}`,
              value,
            ])} FROM ${linkTable} WHERE ${alsoPinned(sql`${key} = ${sourceKeyId}`, pinned)}`,
    getIds: async (keyId, tx?) =>
      requiredMapValue(await linkSide.getIdsByKeys([keyId], tx), keyId),
    idsByKeyPart: reader.byKeysPart,
    idsPart: (keyId) =>
      projectPart(reader.byKeysPart([keyId]), (map) =>
        requiredMapValue(map, keyId),
      ),
    primeForKeys: (keys, found) => {
      const padded = new Map<number, number[]>(
        keys.map((id) => [id, [...(found.get(id) ?? [])]]),
      );
      linkSide.primeLinks(padded);
      return padded;
    },
    primeLinks: (idsByKey) => {
      requireValue(
        primer,
        "This link table side cannot be primed",
      )(new Map([...idsByKey].map(([id, ids]) => [id, [...ids]] as const)));
    },
    removeAll: async (keyId) => {
      await execute(clearStatement([keyId]));
    },
    setIds: (keyId, ids) => executeBatch(replaceStatements([[keyId, ids]])),
    setIdsByKeysTx: async (tx, idsByKey) => {
      if (idsByKey.size) await tx.batch(replaceStatements([...idsByKey]));
    },
    setIdsTx: async (tx, keyId, ids) => {
      await tx.batch(replaceStatements([[keyId, ids]]));
    },
  };
  return linkSide;
};

/** What one record links to, both ways round, when a link table joins a kind of
 * record to itself. */
type BothDirections = { pointsAt: number[]; pointedAtBy: number[] };

const EMPTY_BOTH: BothDirections = { pointedAtBy: [], pointsAt: [] };

/** The two directions through a link table that joins a kind of record to
 * itself. */
export type SelfLinkTableSides = {
  /** Keyed by the `keyColumn` record: the `valueColumn` ids it points at. */
  pointsAt: LinkTableSide;
  /** Keyed by the `valueColumn` record: the `keyColumn` ids pointing at it. */
  pointedAtBy: LinkTableSide;
  bothPart: (ids: IdFilter) => PagePart<Map<number, BothDirections>>;
  readBoth: ReadIdsByKeys<BothDirections>;
  primeBoth: (entries: ReadonlyMap<number, BothDirections>) => void;
  /** Remember subquery both-direction answers for every known key. */
  primeBothForKeys: (
    keys: readonly number[],
    found: ReadonlyMap<number, BothDirections>,
  ) => void;
};

/**
 * Both directions through a link table whose two columns name the same kind of
 * record — a listing's children and the parents it sits under.
 *
 * Both sides share one read and one memory of it. Asking each way round for
 * the same records costs one round trip rather than two. Rows come back ordered
 * by key then value, which leaves every list here ascending.
 */
export const selfLinkTableSides: OverLinkTable<SelfLinkTableSides> = (
  handle,
  keyColumn,
  valueColumn,
) => {
  const table = handle.name;
  const bothDirections = (ids: IdFilter) => {
    const boundIds = idFilterSql(ids);
    const condition = sql`${columnSql(keyColumn)} IN (${boundIds}) OR ${columnSql(valueColumn)} IN (${boundIds})`;
    return linkRowsStatement(table, keyColumn, valueColumn, condition);
  };

  const groupLinks = (ids: readonly number[], rows: LinkRow[]) => {
    const pointsAtById = groupLinkDirection("key_id", "value_id")(rows);
    const pointedAtById = groupLinkDirection("value_id", "key_id")(rows);
    return new Map(
      ids.map((id) => [
        id,
        {
          pointedAtBy: pointedAtById.get(id) ?? [],
          pointsAt: pointsAtById.get(id) ?? [],
        },
      ]),
    );
  };

  const groupBothFromRows = (rows: LinkRow[]) =>
    groupLinks(unique(rows.flatMap((row) => [row.key_id, row.value_id])), rows);

  const links = linkReader(
    table,
    bothDirections,
    groupLinks,
    groupBothFromRows,
  );

  const directionReader = (direction: keyof BothDirections): LinkReader => ({
    byKeysPart: (ids) =>
      projectPart(links.byKeysPart(ids), (both) =>
        mapMapValues(both, (entry) => entry[direction]),
      ),
    getIdsByKeys: async (keyIds) =>
      mapMapValues(
        await links.getIdsByKeys(keyIds),
        (entry) => entry[direction],
      ),
    needsPrimary: links.needsPrimary,
  });

  const sides: SelfLinkTableSides = {
    bothPart: links.byKeysPart,
    pointedAtBy: linkTableSide(handle, valueColumn, keyColumn, {
      reader: directionReader("pointedAtBy"),
    }),
    pointsAt: linkTableSide(handle, keyColumn, valueColumn, {
      reader: directionReader("pointsAt"),
    }),
    primeBoth: (entries) => {
      requireValue(
        links.prime,
        "This self link table cannot be primed",
      )(entries);
    },
    primeBothForKeys: (keys, found) =>
      sides.primeBoth(
        new Map(keys.map((id) => [id, found.get(id) ?? EMPTY_BOTH])),
      ),
    readBoth: links.getIdsByKeys,
  };
  return sides;
};
