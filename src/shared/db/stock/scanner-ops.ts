/**
 * Warehouse scanner database write operations: atomic idempotent stock item
 * moves (with kit accessory moves and `locationCapacities` overload checks).
 */

import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { and, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { stockSnapshotOn } from "#db/stock/attribute-snapshot.ts";
import { replayStockItemByKeyOn, type StockItem } from "#db/stock/items.ts";
import { kitIds, kitItems, kitLinks } from "#db/stock/kit-reads.ts";
import { recordMovement } from "#db/stock/movement-writes.ts";
import { outQuantity } from "#db/stock/on-hand.ts";
import { capacitySnapshotOn, getLocationCapacityMap } from "#db/stock/query.ts";
import { firstRowOn, writtenRowOn } from "#db/stock/revision-writes.ts";
import { byId, mapNotNullish, mapSequential, requiredMapValue } from "#fp";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { LocationCapacity } from "#shared/stock/calculators.ts";
import { itemIsMovable, locationTakes } from "#shared/stock/items.ts";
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

type MoveItem = StockItem & { readonly out: number };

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
  readonly partialMoves: readonly PartialMove[];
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

const moveRowOn = async (
  tx: TxScope,
  row: Pick<StockItem, "id" | "locationId" | "revision" | "status">,
  destinationId: number,
  idempotencyKey: string | null,
): Promise<StockItem> => {
  const updated = await writtenRowOn(
    tx,
    await itemRecords.updateStatement(
      row.id,
      { locationId: destinationId, revision: row.revision + 1 },
      (live) =>
        and(
          equal(live.revision, row.revision),
          equal(live.locationId, row.locationId),
        ),
    ),
    row.id,
  );
  await recordMovement(tx, updated, {
    fromLocationId: row.locationId,
    fromStatus: row.status,
    idempotencyKey,
    kind: "move",
    toLocationId: destinationId,
  });
  return updated;
};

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
): Promise<AccessoryMovePlan> => {
  const ids = kitIds(stored.id, "accessories");
  const [links, items] = await readBatchOn(tx, [
    kitLinks(ids),
    kitItems(ids).select((item) => ({
      id: item.id,
      locationId: item.locationId,
      name: item.name,
      out: outQuantity(item.id),
      quantity: item.quantity,
      revision: item.revision,
      sku: item.sku,
      status: item.status,
    })),
  ]);
  return planAccessoryMoves(
    stored.id,
    stored.locationId,
    destination,
    byId(items),
    links,
  );
};

const partialMoves = mapNotNullish(
  ({ out, quantity, sku }: Pick<MoveItem, "out" | "quantity" | "sku">) =>
    out === 0 ? null : { count: quantity - out, out, sku },
);

const applyPlannedMoveOn = async (
  tx: TxScope,
  stored: MoveItem,
  destination: Pick<StockLocationRow, "id" | "path" | "status">,
  command: MoveStockItemCommand,
): Promise<MoveOutcome> => {
  const accessoryPlan = command.includeAccessories
    ? await accessoryMovePlanOn(tx, stored, destination)
    : NO_ACCESSORY_MOVES;
  const { locationCapacity, overload } = findMoveOverload(
    ...(await capacitySnapshotOn(tx)),
    [stored.id, ...accessoryPlan.toMove.map((acc) => acc.id)],
    destination.id,
  );
  if (overload !== null && !command.allowOverload) {
    return errorResult({ kind: "overloaded", overload });
  }

  const updated = await moveRowOn(
    tx,
    stored,
    destination.id,
    command.idempotencyKey ?? null,
  );
  const movedAccessories = await mapSequential(
    async (
      acc: AccessoryMovePlan["toMove"][number],
    ): Promise<MovedAccessory> => {
      const moved = await moveRowOn(tx, acc, destination.id, null);
      return {
        id: moved.id,
        name: moved.name,
        revision: moved.revision,
        sku: moved.sku,
      };
    },
  )(accessoryPlan.toMove);
  await logNameActivity(STOCK_ITEM_ACTIVITY_NAME)(
    updated.name,
    `moved to ${destination.path}`,
    tx,
  );
  return okResult({
    item: await stockSnapshotOn(tx, "stock_item", updated),
    locationCapacity,
    movedAccessories,
    partialMoves: partialMoves([stored, ...accessoryPlan.toMove]),
    replayed: false,
    skippedAccessories: accessoryPlan.skipped,
  });
};

const moveOutcomeOn = async (
  tx: TxScope,
  stored: MoveItem,
  command: MoveStockItemCommand,
): Promise<MoveOutcome> => {
  const destination = await firstRowOn(
    tx,
    from(tables.stock_locations)
      .where({ id: command.locationId })
      .pick("id", "path", "status"),
  );
  if (destination === undefined) return moveFailure("location_missing");
  if (stored.locationId === destination.id) {
    const { out: _out, ...item } = stored;
    return plainMoveOn(
      tx,
      await stockSnapshotOn(tx, "stock_item", item),
      destination.id,
      false,
    );
  }
  if (!itemIsMovable(stored, stored.quantity - stored.out)) {
    return moveFailure("not_movable");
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
    const stored = await firstRowOn(
      tx,
      itemRecords
        .byId(id)
        .select((item) => ({ ...item, out: outQuantity(id) })),
    );
    if (stored === undefined) return moveFailure("notFound");
    if (revisionIsStale(stored, command.revision)) return moveFailure("stale");
    return moveOutcomeOn(tx, stored, command);
  });
