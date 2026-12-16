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
import { kitDescendantLinksQuery, kitIds } from "#db/stock/accessories.ts";
import {
  checkedOutMapOf,
  SCANNER_ITEM_COLUMNS,
} from "#db/stock/allocations/on-hand.ts";
import {
  attributeOptionLinksQuery,
  optionIdsOf,
} from "#db/stock/attribute-snapshot.ts";
import { replayStockItemByKeyOn, type StockItem } from "#db/stock/items.ts";
import { stockItemsInQuery } from "#db/stock/listing-links.ts";
import { capacityReads, getLocationCapacitySnapshot } from "#db/stock/query.ts";
import { locationSummaryQuery } from "#db/stock/revision-writes.ts";
import {
  commitStockItemMovementsOn,
  firstRowOn,
  type GuardedStockItemMovementWrite,
} from "#db/stock/tx-writes.ts";
import { byId, requiredMapValue } from "#fp";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { LocationCapacity } from "#shared/stock/calculators.ts";
import { canMoveStock, locationTakes } from "#shared/stock/items.ts";
import {
  emptyRecordedMoveReceipt,
  encodeStoredMoveReceipt,
  type MovedAccessory,
  type MoveReceiptEvidence,
  parseStoredMoveReceipt,
  publicMoveReceiptOf,
  type RecordedMoveReceipt,
} from "#shared/stock/move-receipt.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { revisionIsStale } from "#shared/stock/revision.ts";
import {
  findMoveOverload,
  type MovableAccessoryCandidate,
  planAccessoryMoves,
} from "#shared/stock/scanner.ts";
import type {
  MoveStockItemCommand,
  StockLocationOverload,
} from "#shared/stock/wire.ts";

type StockLocationRow = DecodedRowOf<"stock_locations">;

/** Successful move outcome (fresh write, no-op, or idempotent replay). */
type MoveStockItemSuccess = {
  readonly currentLocationPath: string;
  readonly item: StockItem & { readonly attributeOptionIds: number[] };
  readonly locationCapacity: LocationCapacity;
  readonly receipt: MoveReceiptEvidence;
  readonly replayed: boolean;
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

const capacityAndPathOn = async (
  tx: TxScope,
  targetLocationId: number,
  currentLocationId: number,
): Promise<{
  readonly currentLocationPath: string;
  readonly locationCapacity: LocationCapacity;
}> => {
  const { capacities, locations } = await getLocationCapacitySnapshot(
    (reads) => readBatchOn(tx, reads),
    new Set([targetLocationId, currentLocationId]),
  );
  return {
    currentLocationPath: requiredMapValue(byId(locations), currentLocationId)
      .path,
    locationCapacity:
      capacities.get(targetLocationId) ??
      requiredMapValue(capacities, currentLocationId),
  };
};

const moveWrite = (
  row: Pick<StockItem, "id" | "locationId" | "revision" | "status">,
  destinationId: number,
  idempotencyKey: string | null,
  receiptJson: string | null,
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
    receiptJson,
    toLocationId: destinationId,
    toStatus: row.status,
  },
});

const replayReceiptOrNull = (
  prior: {
    readonly kind: string;
    readonly receiptJson: string | null;
    readonly toLocationId: number | null;
  },
  command: MoveStockItemCommand,
): MoveReceiptEvidence | null => {
  if (prior.kind !== "move" || prior.toLocationId !== command.locationId) {
    return null;
  }
  if (prior.receiptJson === null) return { kind: "legacy_unknown" };
  const stored = parseStoredMoveReceipt(prior.receiptJson);
  return stored.includeAccessories === command.includeAccessories &&
    stored.allowOverload === command.allowOverload
    ? publicMoveReceiptOf(stored)
    : null;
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
    (prior) => replayReceiptOrNull(prior, command),
  );
  if (earlier === null) return null;
  if (!earlier.ok) return moveFailure(earlier.error);
  const { currentLocationPath, locationCapacity } = await capacityAndPathOn(
    tx,
    command.locationId,
    earlier.value.item.locationId,
  );
  return okResult({
    currentLocationPath,
    item: earlier.value.item,
    locationCapacity,
    receipt: earlier.value.matched,
    replayed: true,
  });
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
  attributeOptionIds: number[],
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
  const { after, overload } = findMoveOverload(
    locations,
    measureItems,
    packedLinks,
    [stored.id, ...accessoryPlan.toMove.map((acc) => acc.id)],
    destination.id,
    checkedOut,
  );
  if (overload !== null && !command.allowOverload) {
    const overloadedLocation = requireValue(
      await firstRowOn(
        tx,
        from(tables.stock_locations)
          .where({ id: overload.locationId })
          .pick("path"),
      ),
      `Overloaded location ${overload.locationId} left its transaction`,
    );
    return errorResult({
      kind: "overloaded",
      overload: { ...overload, locationPath: overloadedLocation.path },
    });
  }

  const movedAccessories: MovedAccessory[] = accessoryPlan.toMove.map(
    ({ id, name, revision, sku }) => ({
      id,
      name,
      revision: revision + 1,
      sku,
    }),
  );
  const partialMoves = [stored, ...accessoryPlan.toMove].flatMap((item) => {
    const out = checkedOut.get(item.id) ?? 0;
    return out === 0
      ? []
      : [{ count: item.quantity - out, out, sku: item.sku }];
  });
  const receipt: RecordedMoveReceipt = {
    destinationId: destination.id,
    destinationPath: destination.path,
    kind: "recorded",
    movedAccessories,
    partialMoves,
    skippedAccessories: accessoryPlan.skipped,
    sku: stored.sku,
    version: 1,
  };
  const receiptJson =
    command.idempotencyKey === undefined
      ? null
      : encodeStoredMoveReceipt({
          ...receipt,
          allowOverload: command.allowOverload,
          includeAccessories: command.includeAccessories,
        });
  const [updated] = firstOf(
    await commitStockItemMovementsOn(tx, [
      moveWrite(
        stored,
        destination.id,
        command.idempotencyKey ?? null,
        receiptJson,
      ),
      ...accessoryPlan.toMove.map((acc) =>
        moveWrite(acc, destination.id, null, null),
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
    currentLocationPath: destination.path,
    item: { ...updated, attributeOptionIds },
    locationCapacity: requiredMapValue(after, destination.id),
    receipt,
    replayed: false,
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
    const [[stored], [destination], optionRows] = await readBatchOn(tx, [
      itemRecords.byId(id).everyColumn(),
      locationSummaryQuery(command.locationId),
      attributeOptionLinksQuery("stock_item", id).pick("optionId"),
    ]);
    if (stored === undefined) return moveFailure("notFound");
    if (revisionIsStale(stored, command.revision)) return moveFailure("stale");
    if (destination === undefined) return moveFailure("location_missing");
    const attributeOptionIds = optionIdsOf(optionRows);
    if (stored.locationId === destination.id) {
      const { currentLocationPath, locationCapacity } = await capacityAndPathOn(
        tx,
        destination.id,
        destination.id,
      );
      return okResult({
        currentLocationPath,
        item: { ...stored, attributeOptionIds },
        locationCapacity,
        receipt: emptyRecordedMoveReceipt(stored.sku, destination),
        replayed: false,
      });
    }
    if (!locationTakes(destination, stored.status)) {
      return moveFailure("location_closed");
    }
    return applyPlannedMoveOn(
      tx,
      stored,
      attributeOptionIds,
      destination,
      command,
    );
  });
