/**
 * Stock locations table operations.
 *
 * A location keeps its whole path as sealed text and as a blind index, so no
 * two locations share a path. A write that moves a location also writes the
 * new path of each location below it, in the same transaction.
 */

import * as v from "valibot";
import { hmacHash } from "#crypto/hashing.ts";
import { resultRows, type TxScope } from "#db/client.ts";
import {
  readBatch,
  readBatchOn,
  readBatchPrimary,
  readRows,
} from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { from, fromWhereEqual } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { checkedOutMapOf } from "#db/stock/allocations/on-hand.ts";
import {
  readStockSnapshots,
  savedSnapshotResultOn,
} from "#db/stock/attribute-snapshot.ts";
import { capacityItemReads, getLocationCapacityMap } from "#db/stock/query.ts";
import {
  clearStockRecordLinks,
  deleteStoredRow,
  type KeyedWrite,
  keyedSave,
  newScanTokenColumns,
  type RevisionChecked,
  readCheckedRowOn,
  revisionWrites,
  saveStockAttributesOn,
  statusCommand,
} from "#db/stock/revision-writes.ts";
import { deleteFrom } from "#db/write.ts";
import { requiredMapValue } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  type LocationCapacity,
  locationCapacities,
} from "#shared/stock/calculators.ts";
import type {
  StockLocationSaveFailure,
  StockLocationTransition,
  StockLocationTransitionFailure,
} from "#shared/stock/commands.ts";
import type { StockLocationFieldsInput } from "#shared/stock/fields.ts";
import {
  codeOf,
  inTreeOrder,
  type Placement,
  parentPathOf,
  placeLocation,
} from "#shared/stock/hierarchy.ts";
import {
  STOCK_LOCATION_EMPTY_STATUSES,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";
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

const LOCATION_LIST_COLUMNS = [
  "id",
  "innerHeightMm",
  "innerLengthMm",
  "innerWidthMm",
  "kind",
  "maxVolumeCm3",
  "maxWeightG",
  "name",
  "parentId",
  "path",
  "revision",
  "status",
] as const;

/** A location row with its live subtree capacity for the list page. */
export type StockLocationWithCapacity = Pick<
  StockLocation,
  (typeof LOCATION_LIST_COLUMNS)[number] | "code" | "parentPath"
> & {
  readonly capacity: LocationCapacity;
};

/** A location to write. An update names the revision that its page read.
 *  A create names none. */
export type StockLocationInput = StockLocationFieldsInput & RevisionChecked;

/** Attach parsed `code` and `parentPath` segments onto a stock location row. */
export const withPathParts = <Row extends { readonly path: string }>(
  row: Row,
) => ({
  ...row,
  code: codeOf(row.path),
  parentPath: parentPathOf(row.path),
});

/** Direct child locations under `parentId` (concrete or correlated id). */
export const locationChildrenQuery = fromWhereEqual(
  table,
  (loc) => loc.parentId,
);

/** Stock items placed directly in `locationId` (concrete or correlated id). */
export const locationItemsQuery = fromWhereEqual(
  tables.stock_items,
  (item) => item.locationId,
);

/** Every location in tree order with live subtree capacity, for the list page. */
export const getAllStockLocations = async (): Promise<
  StockLocationWithCapacity[]
> => {
  const [rows, items, links, checkedOut] = await readBatch([
    from(table)
      .sortedBy("id")
      .pick(...LOCATION_LIST_COLUMNS),
    ...capacityItemReads(),
  ]);
  const capacities = locationCapacities(
    rows,
    items,
    links,
    undefined,
    checkedOutMapOf(checkedOut),
  );
  return inTreeOrder(
    rows.map((row) => ({
      ...withPathParts(row),
      capacity: requiredMapValue(capacities, row.id),
    })),
  );
};

/** Live subtree capacity for one location on the Edit tab. */
export const getStockLocationCapacity = async (
  id: number,
): Promise<LocationCapacity> =>
  requiredMapValue(
    await getLocationCapacityMap(readBatchPrimary, new Set([id])),
    id,
  );

/** The JSON list includes the choices stored with each location revision. */
export const getStockLocationSnapshots = async (id?: number) =>
  inTreeOrder(
    (await readStockSnapshots("stock_location", id)).map(withPathParts),
  );

/** Narrow location fields in tree order, for image link pickers. */
export const getStockLocationLinkOptions = async (): Promise<
  Pick<StockLocation, "id" | "name" | "path" | "status">[]
> =>
  inTreeOrder(
    await readRows(
      from(table).sortedBy("id").pick("id", "name", "path", "status"),
    ),
  );

/** One location by id, or null when it is gone. */
export const getStockLocation = async (
  id: number,
): Promise<StockLocation | null> => {
  const row = await recordsOf(table).find(id);
  return row === null ? null : withPathParts(row);
};

const readLocationRowOn = readCheckedRowOn(table);

/** Read the location of a checked revision on the open write transaction. */
export const readStockLocationOn = async (tx: TxScope, id: number) =>
  withPathParts(await readLocationRowOn(tx, id));

/** The facts of every location that the tree rules read, on the open
 *  transaction of a save. A save is a rare owner action, and it must see the
 *  whole tree to place one location and to move the locations below it. */
const treeRows = async (tx: TxScope) =>
  resultRows(
    await tx.execute(
      from(table).pick("id", "kind", "parentId", "path", "revision", "status"),
    ),
  );

type PlacedWrite = KeyedWrite<"stock_locations", "pathIndex">;

const saveByPath = keyedSave(
  table,
  "pathIndex",
  "path_taken",
  newScanTokenColumns,
);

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
  key: place.path,
});

/** The create and the update of a location. Each one places the location in
 *  the tree and then writes it. */
export const stockLocationWrites = revisionWrites({
  read: async (tx, id) => {
    const rows = await treeRows(tx);
    return { rows, stored: rows.find((row) => row.id === id) };
  },
  save: async (
    tx,
    id,
    input: StockLocationInput,
    { rows },
    revision,
  ): Promise<Result<StockLocation, StockLocationSaveFailure>> => {
    const kind = v.parse(StockLocationKindSchema, input.kind);
    const placed = placeLocation(rows, id, {
      code: input.code,
      kind,
      parentPath: input.parentPath,
    });
    if (!placed.ok) return placed;
    const saved = await saveByPath(
      id,
      placedWrite(input, kind, placed.value, revision),
      tx,
    );
    if (!saved.ok) return saved;
    await saveStockAttributesOn(
      tx,
      "stock_location",
      saved.value.id,
      input.attributeOptionIds,
      input.attributeRefusalMessage,
    );
    await writeMovedPaths(tx, placed.value.moved);
    return savedSnapshotResultOn("stock_location")(
      tx,
      withPathParts(saved.value),
      id,
      input,
    );
  },
});

/** Whether a location holds another location or a stock item. */
const holdsAnything = async (tx: TxScope, id: number): Promise<boolean> => {
  const [children, items] = await readBatchOn(tx, [
    locationChildrenQuery(id).probe(),
    locationItemsQuery(id).probe(),
  ]);
  return children.length > 0 || items.length > 0;
};

/** Apply one status command against the row inside the write transaction. */
const moveStockLocation = statusCommand({
  activityName: STOCK_LOCATION_ACTIVITY_NAME,
  check: async (tx, id, next) =>
    STOCK_LOCATION_EMPTY_STATUSES.includes(next.status) &&
    (await holdsAnything(tx, id))
      ? errorResult("not_empty" as const)
      : okResult(undefined),
  machine: STOCK_LOCATION_MACHINE,
  rows: recordsOf(table),
  target: "stock_location",
});

/** Move one location to another status. The answer holds the two parts of
 *  its path that the form shows. */
export const transitionStockLocation = async (
  id: number,
  command: StockLocationTransition,
): Promise<
  Result<
    StockLocation & { readonly replayed: boolean },
    StockLocationTransitionFailure
  >
> => {
  const moved = await moveStockLocation(id, command);
  return moved.ok ? okResult(withPathParts(moved.value)) : moved;
};

/** Delete one location and its attributes, notes, and image uses. */
export const deleteStockLocation = deleteStoredRow({
  before: (id) => clearStockRecordLinks("stock_location", id),
  machine: STOCK_LOCATION_MACHINE,
  remove: deleteFrom(table),
  rows: recordsOf(table),
});
