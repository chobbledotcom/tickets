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
  combinePageParts,
  pageRows,
  primaryPart,
  projectPageRows,
  projectPart,
  readPart,
} from "#db/fill-together.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { deleteFrom } from "#db/write.ts";
import { requiredMapValue } from "#fp";
import { andThen, okResult, type Result } from "#shared/result.ts";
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
import { stockSnapshotOn, stockSnapshotsPart } from "./attribute-snapshot.ts";
import {
  capacityItemReads,
  LOCATION_CAPACITY_COLUMNS,
  locationCapacityDataPart,
} from "./query.ts";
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
} from "./revision-writes.ts";

const table = tables.stock_locations;

/** A location as the pages and the API read it: the stored row, with the two
 *  parts of its path that the form shows. */
export type StockLocation = DecodedRowOf<"stock_locations"> & {
  readonly code: string;
  readonly parentPath: string;
};

const LOCATION_LIST_COLUMNS = [
  ...LOCATION_CAPACITY_COLUMNS,
  "kind",
  "name",
  "path",
  "revision",
  "status",
] as const;

/** A location row with its live subtree capacity for the list page. */
export type StockLocationWithCapacity = Pick<
  StockLocation,
  (typeof LOCATION_LIST_COLUMNS)[number] | "code"
> & {
  readonly capacity: LocationCapacity;
};

/** A location to write. An update names the revision that its page read.
 *  A create names none. */
export type StockLocationInput = StockLocationFieldsInput & RevisionChecked;

const withPathParts = <Row extends DecodedRowOf<"stock_locations">>(
  row: Row,
) => ({
  ...row,
  code: codeOf(row.path),
  parentPath: parentPathOf(row.path),
});

/** Every location in tree order with live subtree capacity, as a page part. */
export const allStockLocationsPart = () => {
  const [itemsQuery, linksQuery] = capacityItemReads();
  return combinePageParts(
    {
      items: pageRows(itemsQuery),
      links: pageRows(linksQuery),
      rows: pageRows(from(table).pick(...LOCATION_LIST_COLUMNS)),
    },
    ({ items, links, rows }) => {
      const capacities = locationCapacities(rows, items, links);
      return inTreeOrder(
        rows.map((row) => ({
          ...row,
          capacity: requiredMapValue(capacities, row.id),
          code: codeOf(row.path),
        })),
      );
    },
  );
};

/** Every location in tree order with live subtree capacity, for the list page. */
export const getAllStockLocations = (): Promise<StockLocationWithCapacity[]> =>
  readPart(allStockLocationsPart());

/** Live subtree capacity on the location Overview. */
export const stockLocationCapacityPart = (id: number) =>
  projectPart(
    primaryPart(locationCapacityDataPart()),
    ({ locations, items, links }) =>
      requiredMapValue(
        locationCapacities(locations, items, links, new Set([id])),
        id,
      ),
  );

/** The JSON list includes the choices stored with each location revision. */
export const stockLocationSnapshotsPart = (id?: number) =>
  projectPart(stockSnapshotsPart("stock_location", id), (rows) =>
    inTreeOrder(rows.map(withPathParts)),
  );

/** One location snapshot for a page batch, or null when missing. */
export const stockLocationSnapshotPart = (id: number) =>
  projectPart(stockLocationSnapshotsPart(id), ([row]) => row ?? null);

/** Narrow location fields in tree order, for image link pickers. */
export const stockLocationLinkPart = () =>
  projectPageRows(
    from(table).sortedBy("id").pick("id", "name", "path", "status"),
    (rows) => inTreeOrder(rows),
  );

/** One location by id as a page part, or null when missing. */
export const stockLocationPart = (id: number) =>
  projectPart(recordsOf(table).onePart(id), (row) =>
    row === null ? null : withPathParts(row),
  );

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
    return okResult(
      await stockSnapshotOn(tx, "stock_location", withPathParts(saved.value)),
    );
  },
});

/** Whether a location holds another location or a stock item. */
const holdsAnything = async (tx: TxScope, id: number): Promise<boolean> =>
  (await existsOn(tx, from(table).where({ parentId: id }))) ||
  existsOn(tx, from(tables.stock_items).where({ locationId: id }));

/** Apply one status command against the row inside the write transaction. */
const moveStockLocation = statusCommand({
  activityName: STOCK_LOCATION_ACTIVITY_NAME,
  check: async (tx, id, next) =>
    STOCK_LOCATION_EMPTY_STATUSES.includes(next.status) &&
    (await holdsAnything(tx, id))
      ? "not_empty"
      : null,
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
> => andThen(await moveStockLocation(id, command), withPathParts);

/** Delete one location and its attributes, notes, and image uses. */
export const deleteStockLocation = deleteStoredRow({
  before: (id) => clearStockRecordLinks("stock_location", id),
  machine: STOCK_LOCATION_MACHINE,
  remove: deleteFrom(table),
  rows: recordsOf(table),
});
