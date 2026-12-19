/**
 * Warehouse scanner database write operations: atomic idempotent stock item
 * moves (with kit accessory moves and `locationCapacities` overload checks).
 */

import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { and, equal } from "#db/select/expression.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { kitDescendantLinksQuery, kitIds } from "#db/stock/accessories.ts";
import {
  checkedOutMapOf,
  SCANNER_ITEM_COLUMNS,
} from "#db/stock/allocations/on-hand.ts";
import { stockSnapshotOn } from "#db/stock/attribute-snapshot.ts";
import { replayStockItemByKeyOn, type StockItem } from "#db/stock/items.ts";
import { stockItemsInQuery } from "#db/stock/listing-links.ts";
import { capacityReads, getLocationCapacityMap } from "#db/stock/query.ts";
import { locationSummaryQuery } from "#db/stock/revision-writes.ts";
import {
  commitStockItemMovementsOn,
  type GuardedStockItemMovementWrite,
} from "#db/stock/tx-writes.ts";
import { byId, requiredMapValue } from "#fp";
import { firstOf } from "#shared/required-value.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  type LocationCapacity,
  projectOnHandItems,
} from "#shared/stock/calculators.ts";
import { canMoveStock, locationTakes } from "#shared/stock/items.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { revisionIsStale } from "#shared/stock/revision.ts";
import {
  findMoveOverload,
  type MovableAccessoryCandidate,
  planAccessoryMoves,
} from "#shared/stock/scanner.ts";
import type {
  MovedAccessory,
  MoveStockItemCommand,
  PartialMove,
  SkippedAccessory,
  StockLocationOverload,
} from "#shared/stock/wire.ts";

type StockLocationRow = DecodedRowOf<"stock_locations">;

/** Successful move outcome (fresh write, no-op, or idempotent replay). */
type MoveStockItemSuccess = {
  readonly item: StockItem & { readonly attributeOptionIds: number[] };
  readonly locationCapacity: LocationCapacity;
  readonly movedAccessories: readonly MovedAccessory[];
  readonly partialMoves: readonly PartialMove[];
  readonly replayed: boolean;
  readonly skippedAccessories: readonly SkippedAccessory[];
};

type MoveStockItemError =
  | {
      readonly failure:
        | "idempotency_conflict"
        | "location_closed"
        | "location_missing"
        | "not_movable"
        | "notFound"
        | "stale";
      readonly kind: "failure";
    }
  | { readonly kind: "overloaded"; readonly overload: StockLocationOverload };

type MoveOutcome = Result<MoveStockItemSuccess, MoveStockItemError>;

const itemRecords = recordsOf(tables.stock_items);

const moveFailure = (
  failure: Extract<MoveStockItemError, { readonly kind: "failure" }>["failure"],
): Result<never, MoveStockItemError> =>
  errorResult({ failure, kind: "failure" });

const capacityOfLocationOn = async (
  tx: TxScope,
  locationId: number,
): Promise<LocationCapacity> =>
  requiredMapValue(
    await getLocationCapacityMap(
      (reads) => readBatchOn(tx, reads),
      new Set([locationId]),
    ),
    locationId,
  );

/** The answer of a move that changed no accessory. */
const plainMoveOn = async (
  tx: TxScope,
  item: MoveStockItemSuccess["item"],
  locationId: number,
  replayed: boolean,
): Promise<MoveOutcome> =>
  okResult({
    item,
    locationCapacity: await capacityOfLocationOn(tx, locationId),
    movedAccessories: [],
    partialMoves: [],
    replayed,
    skippedAccessories: [],
  });

const moveWrite = (
  row: Pick<StockItem, "id" | "locationId" | "revision" | "status">,
  destinationId: number,
  idempotencyKey: string | null,
): GuardedStockItemMovementWrite => ({
  changes: { locationId: destinationId, revision: row.revision + 1 },
  guard: (live) =>
    and(
      equal(live.revision, row.revision),
      equal(live.locationId, row.locationId),
    ),
  id: row.id,
  movement: {
    fromLocationId: row.locationId,
    fromStatus: row.status,
    idempotencyKey,
    kind: "move",
    toLocationId: destinationId,
    toStatus: row.status,
  },
});

const replayMoveOn = async (
  tx: TxScope,
  id: number,
  command: MoveStockItemCommand,
): Promise<MoveOutcome | null> => {
  const earlier = await replayStockItemByKeyOn(
    tx,
    id,
    command.idempotencyKey,
    (prior) =>
      prior.kind === "move" && prior.toLocationId === command.locationId
        ? true
        : null,
  );
  if (earlier === null) return null;
  return earlier.ok
    ? plainMoveOn(tx, earlier.value.item, command.locationId, true)
    : moveFailure(earlier.error);
};

type AccessoryMovePlan = ReturnType<
  typeof planAccessoryMoves<
    MovableAccessoryCandidate & { readonly revision: number }
  >
>;

const NO_ACCESSORY_MOVES: AccessoryMovePlan = { skipped: [], toMove: [] };

const applyPlannedMoveOn = async (
  tx: TxScope,
  stored: StockItem,
  destination: Pick<StockLocationRow, "id" | "path" | "status">,
  command: MoveStockItemCommand,
): Promise<MoveOutcome> => {
  const [
    locations,
    measureItems,
    packedLinks,
    checkedOutRows,
    kitLinks,
    kitItems,
  ] = command.includeAccessories
    ? await readBatchOn(tx, [
        ...capacityReads(),
        kitDescendantLinksQuery(stored.id),
        stockItemsInQuery(kitIds(stored.id, "accessories")).pick(
          ...SCANNER_ITEM_COLUMNS,
        ),
      ])
    : [
        ...(await readBatchOn(tx, capacityReads())),
        [] as DecodedRowOf<"stock_item_accessories">[],
        [] as (MovableAccessoryCandidate & { readonly revision: number })[],
      ];
  const checkedOut = checkedOutMapOf(checkedOutRows);
  if (!canMoveStock(stored, checkedOut.get(stored.id) ?? 0)) {
    return moveFailure("not_movable");
  }
  const accessoryPlan = command.includeAccessories
    ? planAccessoryMoves(
        stored.id,
        stored.locationId,
        destination,
        byId(kitItems),
        kitLinks,
        checkedOut,
      )
    : NO_ACCESSORY_MOVES;
  const { locationCapacity, overload } = findMoveOverload(
    locations,
    projectOnHandItems(measureItems, checkedOut),
    packedLinks,
    [stored.id, ...accessoryPlan.toMove.map((acc) => acc.id)],
    destination.id,
  );
  if (overload !== null && !command.allowOverload) {
    return errorResult({ kind: "overloaded", overload });
  }

  const movedAccessories: MovedAccessory[] = accessoryPlan.toMove.map(
    ({ id, name, revision, sku }) => ({
      id,
      name,
      revision: revision + 1,
      sku,
    }),
  );
  const partialMoves: PartialMove[] = [stored, ...accessoryPlan.toMove].flatMap(
    (item) => {
      const out = checkedOut.get(item.id) ?? 0;
      return out === 0
        ? []
        : [{ count: item.quantity - out, out, sku: item.sku }];
    },
  );
  const [updated] = firstOf(
    await commitStockItemMovementsOn(tx, [
      moveWrite(stored, destination.id, command.idempotencyKey ?? null),
      ...accessoryPlan.toMove.map((acc) =>
        moveWrite(acc, destination.id, null),
      ),
    ]),
    `Stock move missing updated root item ${stored.id}`,
  );
  await logNameActivity(STOCK_ITEM_ACTIVITY_NAME)(
    updated.name,
    `moved to ${destination.path}`,
    tx,
  );
  return okResult({
    item: await stockSnapshotOn(tx, "stock_item", updated),
    locationCapacity,
    movedAccessories,
    partialMoves,
    replayed: false,
    skippedAccessories: accessoryPlan.skipped,
  });
};

/** Move a stock item and its same-location kit accessories in one transaction.
 *  Checks revision fencing, overload confirmation, and optional replay keys. */
export const moveStockItem = (
  id: number,
  command: MoveStockItemCommand,
): Promise<MoveOutcome> =>
  withTransaction(async (tx) => {
    const replayed = await replayMoveOn(tx, id, command);
    if (replayed !== null) return replayed;
    const [[stored], [destination]] = await readBatchOn(tx, [
      itemRecords.byId(id).everyColumn(),
      locationSummaryQuery(command.locationId),
    ]);
    if (stored === undefined) return moveFailure("notFound");
    if (revisionIsStale(stored, command.revision)) return moveFailure("stale");
    if (destination === undefined) return moveFailure("location_missing");
    if (stored.locationId === destination.id) {
      return plainMoveOn(
        tx,
        await stockSnapshotOn(tx, "stock_item", stored),
        destination.id,
        false,
      );
    }
    if (!locationTakes(destination, stored.status)) {
      return moveFailure("location_closed");
    }
    return applyPlannedMoveOn(tx, stored, destination, command);
  });
