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
import {
  allKitLinksQuery,
  packedKitLinksQuery,
} from "#db/stock/accessories.ts";
import { stockSnapshotOn } from "#db/stock/attribute-snapshot.ts";
import {
  recordMovement,
  replayStockItemByKeyOn,
  type StockItem,
} from "#db/stock/items.ts";
import {
  locationCapacityQuery,
  onHandMeasureItemsQuery,
} from "#db/stock/query.ts";
import { firstRowOn, writtenRowOn } from "#db/stock/revision-writes.ts";
import { byId, mapSequential, requiredMapValue } from "#fp";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  type LocationCapacity,
  locationCapacities,
} from "#shared/stock/calculators.ts";
import { itemIsMovable, locationTakes } from "#shared/stock/items.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { revisionIsStale } from "#shared/stock/revision.ts";
import {
  findMoveOverload,
  type MovableAccessoryCandidate,
  planAccessoryMoves,
  type SkippedAccessory,
  type StockLocationOverload,
} from "#shared/stock/scanner.ts";

type StockLocationRow = DecodedRowOf<"stock_locations">;

/** Input command to `moveStockItem`. */
export type MoveStockItemCommand = {
  readonly allowOverload: boolean;
  readonly idempotencyKey?: string | undefined;
  readonly includeAccessories: boolean;
  readonly locationId: number;
  readonly revision: number;
};

/**
 * One accessory moved atomically alongside its parent item.
 *
 * @unread-fields external-output: serialized into move response JSON by
 *   api-stock-scanner.ts
 */
export type MovedAccessorySummary = {
  readonly id: number;
  readonly name: string;
  readonly revision: number;
  readonly sku: string;
};

/**
 * Successful move outcome (fresh write, no-op already-there, or idempotent replay).
 *
 * @unread-fields external-output: serialized into move response JSON by
 *   api-stock-scanner.ts
 */
export type MoveStockItemSuccess = {
  readonly item: StockItem & { readonly attributeOptionIds: number[] };
  readonly locationCapacity: LocationCapacity;
  readonly movedAccessories: readonly MovedAccessorySummary[];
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

const itemRecords = recordsOf(tables.stock_items);

const moveFailure = (
  failure: Extract<MoveStockItemError, { readonly kind: "failure" }>["failure"],
): Result<never, MoveStockItemError> =>
  errorResult({ failure, kind: "failure" });

const readCapacityInputsOn = (tx: TxScope) =>
  readBatchOn(tx, [
    locationCapacityQuery(),
    onHandMeasureItemsQuery(),
    packedKitLinksQuery(),
  ]);

const capacityOfLocationOn = async (
  tx: TxScope,
  locationId: number,
): Promise<LocationCapacity> => {
  const [locations, items, packedLinks] = await readCapacityInputsOn(tx);
  return requiredMapValue(
    locationCapacities(locations, items, packedLinks),
    locationId,
  );
};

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
): Promise<Result<MoveStockItemSuccess, MoveStockItemError> | null> => {
  const replayed = await replayStockItemByKeyOn(
    tx,
    id,
    command.idempotencyKey,
    (prior) =>
      prior.kind === "move" && prior.toLocationId === command.locationId,
  );
  if (replayed === null) return null;
  if (!replayed.ok) return moveFailure(replayed.error);
  const { replayed: _flag, ...item } = replayed.value;
  return okResult({
    item,
    locationCapacity: await capacityOfLocationOn(tx, command.locationId),
    movedAccessories: [],
    replayed: true,
    skippedAccessories: [],
  });
};

const accessoryMovePlanOn = async (
  tx: TxScope,
  stored: Pick<StockItem, "id" | "locationId">,
  destination: Pick<StockLocationRow, "id" | "status">,
): Promise<{
  readonly skipped: readonly SkippedAccessory[];
  readonly toMove: readonly (MovableAccessoryCandidate & {
    readonly revision: number;
  })[];
}> => {
  const [kitLinks, allItems] = await readBatchOn(tx, [
    allKitLinksQuery(),
    from(tables.stock_items).pick(
      "id",
      "locationId",
      "name",
      "revision",
      "sku",
      "status",
    ),
  ]);
  return planAccessoryMoves(
    stored.id,
    stored.locationId,
    destination,
    byId(allItems),
    kitLinks,
  );
};

const applyPlannedMoveOn = async (
  tx: TxScope,
  stored: StockItem,
  destination: Pick<StockLocationRow, "id" | "path" | "status">,
  command: MoveStockItemCommand,
): Promise<Result<MoveStockItemSuccess, MoveStockItemError>> => {
  const accessoryPlan = command.includeAccessories
    ? await accessoryMovePlanOn(tx, stored, destination)
    : {
        skipped: [] as readonly SkippedAccessory[],
        toMove: [] as readonly (MovableAccessoryCandidate & {
          readonly revision: number;
        })[],
      };
  const [locations, onHandItems, packedLinks] = await readCapacityInputsOn(tx);
  const movingIds = [stored.id, ...accessoryPlan.toMove.map((acc) => acc.id)];
  const { after, overload } = findMoveOverload(
    locations,
    onHandItems,
    packedLinks,
    movingIds,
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
      acc: (typeof accessoryPlan.toMove)[number],
    ): Promise<MovedAccessorySummary> => {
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
    locationCapacity: requiredMapValue(after, destination.id),
    movedAccessories,
    replayed: false,
    skippedAccessories: accessoryPlan.skipped,
  });
};

const moveOutcomeOn = async (
  tx: TxScope,
  stored: StockItem,
  command: MoveStockItemCommand,
): Promise<Result<MoveStockItemSuccess, MoveStockItemError>> => {
  const destination = await firstRowOn(
    tx,
    from(tables.stock_locations)
      .where({ id: command.locationId })
      .pick("id", "path", "status"),
  );
  if (destination === undefined) return moveFailure("location_missing");
  if (stored.locationId === destination.id) {
    return okResult({
      item: await stockSnapshotOn(tx, "stock_item", stored),
      locationCapacity: await capacityOfLocationOn(tx, destination.id),
      movedAccessories: [],
      replayed: false,
      skippedAccessories: [],
    });
  }
  if (!itemIsMovable(stored)) return moveFailure("not_movable");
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
): Promise<Result<MoveStockItemSuccess, MoveStockItemError>> =>
  withTransaction(async (tx) => {
    const replayed = await replayMoveOn(tx, id, command);
    if (replayed !== null) return replayed;
    const stored = await firstRowOn(tx, itemRecords.byId(id).everyColumn());
    if (stored === undefined) return moveFailure("notFound");
    if (revisionIsStale(stored, command.revision)) return moveFailure("stale");
    return moveOutcomeOn(tx, stored, command);
  });
