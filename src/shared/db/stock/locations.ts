/**
 * Stock locations table operations.
 *
 * A location keeps its whole path as sealed text and as a blind index. The
 * blind index keeps the path unique: the condition that no other row holds
 * it is part of each write statement. A write that moves a location also
 * writes the new path of each location below it, in the same transaction.
 * Each write adds one to `revision`, and an update names the revision that
 * its page read, so a stale page changes nothing.
 */

import * as v from "valibot";
import { hmacHash } from "#crypto/hashing.ts";
import { indexedWrites, unclaimedInTable } from "#db/blind-index-writes.ts";
import {
  resultRows,
  type TxScope,
  useTransaction,
  withTransaction,
} from "#db/client.ts";
import { existsOn, type RecordChanges, recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { deleteFrom } from "#db/write.ts";
import { firstOf } from "#shared/required-value.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  planStockLocationTransition,
  type StockLocationDeleteFailure,
  type StockLocationSaveFailure,
  type StockLocationTransition,
  type StockLocationTransitionFailure,
} from "#shared/stock/commands.ts";
import type { StockLocationFieldsInput } from "#shared/stock/fields.ts";
import {
  codeOf,
  inTreeOrder,
  type Placement,
  parentPathOf,
  placeLocation,
} from "#shared/stock/hierarchy.ts";
import { stockLocationDeletable } from "#shared/stock/machines.ts";
import {
  STOCK_LOCATION_ACTIVITY_NAME,
  type StockLocationKind,
  StockLocationKindSchema,
} from "#shared/stock/primitives.ts";

const table = tables.stock_locations;

/** A location as the pages and the API read it: the stored row, with the two
 *  parts of its path that the form shows. */
export type StockLocation = DecodedRowOf<"stock_locations"> & {
  readonly code: string;
  readonly parentPath: string;
};

/** A location to write. An update names the revision that its page read.
 *  A create names none. */
export type StockLocationInput = StockLocationFieldsInput & {
  readonly expectedRevision: number | null;
};

const withPathParts = (
  row: DecodedRowOf<"stock_locations">,
): StockLocation => ({
  ...row,
  code: codeOf(row.path),
  parentPath: parentPathOf(row.path),
});

const allRows = requestCachedTable(table, "id");

/** Every location in tree order, for the list page and the JSON list. */
export const getAllStockLocations = async (): Promise<StockLocation[]> =>
  inTreeOrder((await allRows.getAll()).map(withPathParts));

/** One location by id, or null when it is gone. */
export const getStockLocation = async (
  id: number,
): Promise<StockLocation | null> => {
  const row = await recordsOf(table).find(id);
  return row === null ? null : withPathParts(row);
};

/** The facts of every location that the tree rules read, on the open
 *  transaction of a save. A save is a rare owner action, and it must see the
 *  whole tree to place one location and to move the locations below it. */
const treeRows = async (tx: TxScope) =>
  resultRows(
    await tx.execute(
      from(table).pick("id", "kind", "parentId", "path", "revision", "status"),
    ),
  );

/** The columns one save writes, and the path that its blind index covers. */
type PlacedWrite = {
  readonly columns: Omit<RecordChanges<"stock_locations">, "pathIndex">;
  readonly path: string;
};

const indexed = indexedWrites({
  columns: (write: PlacedWrite) => write.columns,
  index: {
    field: "pathIndex",
    of: (write: PlacedWrite) => hmacHash(write.path),
    taken: "path_taken",
    unclaimed: unclaimedInTable("path_index", table.name),
  },
  table,
});

/** Write the new path of each location below one that moved. */
const writeMovedPaths = async (
  tx: TxScope,
  moved: Placement["moved"],
): Promise<void> => {
  if (moved.length === 0) return;
  await tx.batch(
    await Promise.all(
      moved.map(async (below) =>
        recordsOf(table).updateStatement(below.id, {
          path: below.path,
          pathIndex: await hmacHash(below.path),
        }),
      ),
    ),
  );
};

/** The columns of one save at the place that the tree gave it. */
const placedWrite = (
  input: StockLocationInput,
  kind: StockLocationKind,
  place: Placement,
  revision: number,
): PlacedWrite => ({
  columns: {
    innerHeightMm: input.innerHeightMm,
    innerLengthMm: input.innerLengthMm,
    innerWidthMm: input.innerWidthMm,
    kind,
    maxVolumeCm3: input.maxVolumeCm3,
    maxWeightG: input.maxWeightG,
    name: input.name,
    notes: input.notes,
    parentId: place.parentId,
    path: place.path,
    revision,
  },
  path: place.path,
});

/** Why an update cannot start from the row that its page read, or null. A
 *  parallel delete can remove the row after the route loads it. */
const unreadRow = (
  stored: { readonly revision: number } | undefined,
  input: StockLocationInput,
): "notFound" | "stale" | null => {
  if (stored === undefined) return "notFound";
  return stored.revision === input.expectedRevision ? null : "stale";
};

/** Place and write one location. `id` is null for a new location. */
const saveStockLocation = (
  id: number | null,
  input: StockLocationInput,
  transaction?: TxScope,
): Promise<Result<StockLocation, StockLocationSaveFailure>> =>
  useTransaction(transaction, async (tx) => {
    const rows = await treeRows(tx);
    const stored = rows.find((row) => row.id === id);
    const unreadable = id === null ? null : unreadRow(stored, input);
    if (unreadable !== null) return errorResult(unreadable);
    const kind = v.parse(StockLocationKindSchema, input.kind);
    const placed = placeLocation(rows, id, {
      code: input.code,
      kind,
      parentPath: input.parentPath,
    });
    if (!placed.ok) return placed;
    // A new location starts at revision 1.
    const write = placedWrite(
      input,
      kind,
      placed.value,
      (stored?.revision ?? 0) + 1,
    );
    const saved =
      id === null
        ? await indexed.create(write, undefined, tx)
        : await indexed.update(id, write, tx);
    if (!saved.ok) return saved;
    await writeMovedPaths(tx, placed.value.moved);
    return okResult(withPathParts(saved.value));
  });

export const stockLocationWrites = {
  create: (input: StockLocationInput, transaction?: TxScope) =>
    saveStockLocation(null, input, transaction),
  update: saveStockLocation,
};

/** The revision and the status that a write reads before it changes a row. */
type StoredState = Pick<DecodedRowOf<"stock_locations">, "revision" | "status">;

/** Read the live row in the write transaction. A parallel delete can remove
 *  it after the route loads it. */
const onStoredLocation = <Value, Failure extends string>(
  id: number,
  work: (tx: TxScope, stored: StoredState) => Promise<Result<Value, Failure>>,
): Promise<Result<Value, Failure | "notFound">> =>
  withTransaction(async (tx) => {
    const [stored] = resultRows(
      await tx.execute(from(table).where({ id }).pick("revision", "status")),
    );
    return stored === undefined ? errorResult("notFound") : work(tx, stored);
  });

/** Apply one status command against the row inside the write transaction. */
export const transitionStockLocation = (
  id: number,
  command: StockLocationTransition,
): Promise<Result<StockLocation, StockLocationTransitionFailure>> =>
  onStoredLocation<StockLocation, StockLocationTransitionFailure>(
    id,
    async (tx, stored) => {
      const planned = planStockLocationTransition(stored, command);
      if (!planned.ok) return planned;
      const { blockedByChildren, changes } = planned.value;
      if (
        blockedByChildren !== null &&
        (await existsOn(tx, from(table).where({ parentId: id })))
      ) {
        return errorResult(blockedByChildren);
      }
      const update = await recordsOf(table).updateStatement(id, changes);
      const [row] = firstOf(
        resultRows(await tx.execute(update)),
        `Stock location ${id} left its transaction`,
      );
      await logNameActivity(STOCK_LOCATION_ACTIVITY_NAME)(
        row.name,
        `moved to ${changes.status}`,
        tx,
      );
      return okResult(withPathParts(row));
    },
  );

/** Delete one location. Only a status that the machine marks as deletable
 *  lets its location go. Such a location holds no other location. */
export const deleteStockLocation = (
  id: number,
): Promise<Result<null, StockLocationDeleteFailure>> =>
  onStoredLocation(id, async (tx, stored) => {
    if (!stockLocationDeletable(stored)) {
      return errorResult("not_retired");
    }
    await tx.execute(deleteFrom(table).where({ id }));
    return okResult(null);
  });
