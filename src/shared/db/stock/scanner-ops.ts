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
import { stockSnapshotOn } from "#db/stock/attribute-snapshot.ts";
import { replayStockItemByKeyOn, type StockItem } from "#db/stock/items.ts";
import { stockItemsInQuery } from "#db/stock/listing-links.ts";
import { checkedOutMapOf, SCANNER_ITEM_COLUMNS } from "#db/stock/on-hand.ts";
import { capacityReads, getLocationCapacityMap } from "#db/stock/query.ts";
import { readLocationSummaryOn } from "#db/stock/revision-writes.ts";
import {
  commitStockItemMovementsOn,
  firstRowOn,
  type GuardedStockItemWrite,
} from "#db/stock/tx-writes.ts";
import { byId, requiredMapValue } from "#fp";
import { firstOf } from "#shared/required-value.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { LocationCapacity } from "#shared/stock/calculators.ts";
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
  SkippedAccessory,
  StockLocationOverload,
} from "#shared/stock/wire.ts";

type StockLocationRow = DecodedRowOf<"stock_locations">;

/**
 * Successful move outcome (fresh write, no-op, or idempotent replay).
 *
 * @unread-fields external-output: serialized into move JSON by
 *   api-stock-scanner.ts
 */
export type MoveStockItemSuccess = {
  readonly item: StockItem & { readonly attributeOptionIds: number[] };
  readonly locationCapacity: LocationCapacity;
  readonly movedAccessories: readonly MovedAccessory[];
  readonly partialMoves?: readonly {
    count: number;
    out: number;
    sku: string;
  }[];
  readonly replayed: boolean;
  readonly skippedAccessories: readonly SkippedAccessory[];
};

export type MoveStockItemError =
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
    await getLocationCapacityMap((reads) => readBatchOn(tx, reads)),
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
    replayed,
    skippedAccessories: [],
  });

const moveWrite = (
  row: Pick<StockItem, "id" | "locationId" | "revision" | "status">,
  destinationId: number,
  idempotencyKey: string | null,
): GuardedStockItemWrite => ({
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
      prior.kind === "move" && prior.toLocationId === command.locationId,
  );
  if (earlier === null) return null;
  return earlier.ok
    ? plainMoveOn(tx, earlier.value, command.locationId, true)
    : moveFailure(earlier.error);
};

type AccessoryMovePlan = ReturnType<
  typeof planAccessoryMoves<
    MovableAccessoryCandidate & { readonly revision: number }
  >
>;

const NO_ACCESSORY_MOVES: AccessoryMovePlan = { skipped: [], toMove: [] };

const accessoryMovePlanOn = async (
  tx: TxScope,
  stored: Pick<StockItem, "id" | "locationId">,
  destination: Pick<StockLocationRow, "id" | "status">,
  checkedOut: ReadonlyMap<number, number>,
): Promise<AccessoryMovePlan> => {
  const descendants = kitIds(stored.id, "accessories");
  const [kitLinks, kitItems] = await readBatchOn(tx, [
    kitDescendantLinksQuery(stored.id),
    stockItemsInQuery(descendants).pick(...SCANNER_ITEM_COLUMNS),
  ]);
  return planAccessoryMoves(
    stored.id,
    stored.locationId,
    destination,
    byId(kitItems),
    kitLinks,
    checkedOut,
  );
};

const applyPlannedMoveOn = async (
  tx: TxScope,
  stored: StockItem,
  destination: Pick<StockLocationRow, "id" | "path" | "status">,
  command: MoveStockItemCommand,
): Promise<MoveOutcome> => {
  const [locations, measureItems, packedLinks, checkedOutRows] =
    await readBatchOn(tx, capacityReads());
  const checkedOut = checkedOutMapOf(checkedOutRows);
  if (!canMoveStock(stored, checkedOut.get(stored.id) ?? 0)) {
    return moveFailure("not_movable");
  }
  const accessoryPlan = command.includeAccessories
    ? await accessoryMovePlanOn(tx, stored, destination, checkedOut)
    : NO_ACCESSORY_MOVES;
  const { after, overload } = findMoveOverload(
    locations,
    measureItems,
    packedLinks,
    [stored.id, ...accessoryPlan.toMove.map((acc) => acc.id)],
    destination.id,
    checkedOut,
  );
  if (overload !== null && !command.allowOverload) {
    return errorResult({ kind: "overloaded", overload });
  }

  const [updated, ...movedAccessoryRows] = firstOf(
    await commitStockItemMovementsOn(tx, [
      moveWrite(stored, destination.id, command.idempotencyKey ?? null),
      ...accessoryPlan.toMove.map((acc) =>
        moveWrite(acc, destination.id, null),
      ),
    ]),
    `Stock move missing updated root item ${stored.id}`,
  );
  const movedAccessories: MovedAccessory[] = movedAccessoryRows.map(
    ({ id, name, revision, sku }) => ({ id, name, revision, sku }),
  );
  await logNameActivity(STOCK_ITEM_ACTIVITY_NAME)(
    updated.name,
    `moved to ${destination.path}`,
    tx,
  );
  const partialMoves = [stored, ...accessoryPlan.toMove].flatMap((item) => {
    const out = checkedOut.get(item.id) ?? 0;
    return out === 0
      ? []
      : [{ count: item.quantity - out, out, sku: item.sku }];
  });
  return okResult({
    item: await stockSnapshotOn(tx, "stock_item", updated),
    locationCapacity: requiredMapValue(after, destination.id),
    movedAccessories,
    ...(partialMoves.length > 0 && { partialMoves }),
    replayed: false,
    skippedAccessories: accessoryPlan.skipped,
  });
};

const moveOutcomeOn = async (
  tx: TxScope,
  stored: StockItem,
  command: MoveStockItemCommand,
): Promise<MoveOutcome> => {
  const destination = await readLocationSummaryOn(tx, command.locationId);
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
    const stored = await firstRowOn(tx, itemRecords.byId(id).everyColumn());
    if (stored === undefined) return moveFailure("notFound");
    if (revisionIsStale(stored, command.revision)) return moveFailure("stale");
    return moveOutcomeOn(tx, stored, command);
  });
