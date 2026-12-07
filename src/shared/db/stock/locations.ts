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
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { existsOn, type RecordChanges, recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { deleteFrom } from "#db/write.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockLocationFieldsInput } from "#shared/stock/fields.ts";
import {
  codeOf,
  inTreeOrder,
  type Placement,
  type PlacementError,
  parentPathOf,
  placeLocation,
} from "#shared/stock/hierarchy.ts";
import {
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

/** Why a save writes nothing. */
export type StockLocationSaveError = PlacementError | "path_taken" | "stale";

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
      from(table).pick("id", "kind", "parentId", "path", "revision"),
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

/** Place and write one location. `id` is null for a new location. */
const saveStockLocation = (
  id: number | null,
  input: StockLocationInput,
): Promise<Result<StockLocation, StockLocationSaveError | "notFound">> =>
  withTransaction(async (tx) => {
    const rows = await treeRows(tx);
    const storedRevision = rows.find((row) => row.id === id)?.revision;
    // A row that a parallel delete removed holds no revision, so it is stale.
    if (id !== null && storedRevision !== input.expectedRevision) {
      return errorResult("stale");
    }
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
      (storedRevision ?? 0) + 1,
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
  create: (input: StockLocationInput) => saveStockLocation(null, input),
  update: saveStockLocation,
};

/** Delete one location. A location that holds another location stays. */
export const deleteStockLocation = (
  id: number,
): Promise<Result<null, "not_empty">> =>
  withTransaction(async (tx) => {
    if (await existsOn(tx, from(table).where({ parentId: id }))) {
      return errorResult("not_empty");
    }
    await tx.execute(deleteFrom(table).where({ id }));
    return okResult(null);
  });
