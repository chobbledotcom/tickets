/**
 * Production-DB fixture and snapshot reader for `verification/StockAllocations.tla`.
 * Seeds one unit item (with one missing required accessory), one bulk item
 * linked to a pool (qty 2), movable bins B2 and B3, and three dated daily
 * booking lines (Saturday, Saturday–Sunday, Sunday).
 */

import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { attachStockItemAccessory } from "#db/stock/accessories.ts";
import { activeHoldsQuery } from "#db/stock/hold-reads.ts";
import { transitionStockItem } from "#db/stock/items.ts";
import { poolListingLinks, stockPoolWrites } from "#db/stock/pools.ts";
import { lazyRef } from "#fp";
import {
  type HoldAction,
  holdEvidence,
  holdHistory,
  lossReview,
} from "#scripts/verify-models/stock/allocations-claims.ts";
import {
  MOVE_KEY,
  type MoveAction,
  prepareBins,
  storedMoveReceiptTag,
} from "#scripts/verify-models/stock/allocations-moves.ts";
import {
  type AllocSlotId,
  bookOrderSlots,
  REVIEWED_KEY,
  TRANSFER_KEY,
} from "#scripts/verify-models/stock/allocations-review.ts";
import { seedDailyStockRoom } from "#scripts/verify-models/stock/booking-setup.ts";
import { addItem } from "#scripts/verify-models/stock/fixtures.ts";
import { findLinkPair } from "#scripts/verify-models/stock/link-model.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireSuccess } from "#shared/result.ts";
import { isAllocationActive } from "#shared/stock/machines.ts";
import type { ApproveStockPlanCommand } from "#shared/stock/plan/result.ts";
import { todayDateInTz } from "#shared/timezone.ts";

export type AllocItemId = 1 | 2;

export type AllocCommand =
  | readonly [
      (
        | "reserve"
        | "checkoutNow"
        | "checkOut"
        | "returnAlloc"
        | "cancelAlloc"
        | "markLost"
        | "previewLoss"
        | "wrongLoss"
        | "transferHold"
      ),
      AllocItemId,
      AllocSlotId,
    ]
  | readonly [
      "startMaint" | "finishMaint" | HoldAction | "releaseHold",
      AllocItemId,
      0,
    ]
  | readonly [
      "manualCheckout" | "manualCheckIn" | "moveShelf" | MoveAction,
      1,
      0,
    ]
  | readonly ["returnReviewed", 1, 1, string]
  | readonly ["restorePeg", 1, 0]
  | readonly ["saturday" | "sunday", 2, 0]
  | readonly ["transferExpired", 2, 3]
  | readonly ["approvePlan" | "replayPlan", 2, 0]
  | readonly ["staleMarkLost" | "returnAfterLost", 2, 1]
  | readonly [
      (
        | "reserveKey"
        | "reserveReviewed"
        | "replayReviewed"
        | "replayReserved"
        | "replayCheckedOut"
        | "transferHoldFailKit"
        | "transferHoldKey"
        | "replayTransfer"
      ),
      1,
      1,
    ];

export const REPLAY_KEY = "tla-slot-1-reserve";
export const STORED_TRANSFER_KEY = `transfer:kit:${TRANSFER_KEY}`;
export const PLAN_KEY = "tla-weekend-plan";
export const ALLOCATION_KEYS = ["stockItemId", "listingAttendeeId"] as const;

export const prepareAllocationsFixture = async (advanceDay: () => void) => {
  const { homeId, listingId, unitId } = await seedDailyStockRoom({
    customisableDays: true,
    durationDays: 3,
    name: "Hire Tent",
    slug: "hire-tent",
  });
  const missingPeg = await addItem("PEG-01", homeId, { itemKind: "accessory" });
  requireSuccess(
    await attachStockItemAccessory(unitId, {
      accessoryItemId: missingPeg.id,
      packedInsideParent: false,
      quantityRequired: 1,
      requiredInKit: true,
    }),
  );
  requireSuccess(
    await transitionStockItem(missingPeg.id, {
      event: "report_missing",
      revision: missingPeg.revision,
    }),
  );

  const bins = await prepareBins(homeId);
  const pool = requireSuccess(await stockPoolWrites.create({ name: "Chairs" }));
  requireSuccess(await poolListingLinks.attach(pool.id, listingId, 1));
  const bulk = await addItem("CHAIRS", homeId, {
    poolId: pool.id,
    quantity: 2,
    trackingMode: "bulk",
  });
  const [getB1State, setB1State] = lazyRef<readonly [number, number]>(() => [
    0, 0,
  ]);
  const [getTransfer, setTransfer] = lazyRef<{
    holdId: number;
    holdRevision: number;
    revision: number;
  } | null>(() => null);
  const [getPlanCommand, setPlanCommand] =
    lazyRef<ApproveStockPlanCommand | null>(() => null);
  return {
    ...bins,
    ...(await bookOrderSlots(listingId)),
    advanceDay,
    bulkId: bulk.id,
    getB1State,
    getPlanCommand,
    getTransfer,
    loss: lossReview(),
    pegId: missingPeg.id,
    setB1State,
    setPlanCommand,
    setTransfer,
    unitId,
  };
};

export type AllocationsFixture = Awaited<
  ReturnType<typeof prepareAllocationsFixture>
>;

export const storedAllocationsSnapshot = async (
  fixture: AllocationsFixture,
) => {
  const today = todayDateInTz(settingsRead.timezone);
  const [items, allAllocs, moveRows, bins, holds, live] =
    await readBatchPrimary([
      from(tables.stock_items).pick(
        "id",
        "locationId",
        "quantity",
        "revision",
        "status",
      ),
      from(tables.stock_allocations).pick(
        "id",
        "idempotencyKey",
        "initialStatus",
        "listingAttendeeId",
        "quantity",
        "revision",
        "status",
        "stockItemId",
      ),
      from(tables.stock_movements)
        .where({ stockItemId: fixture.unitId })
        .pick("idempotencyKey", "receiptJson"),
      from(tables.stock_locations).where({ id: fixture.binB2Id }).pick("path"),
      holdHistory(),
      activeHoldsQuery(today),
    ]);
  const allocs = allAllocs.filter(isAllocationActive);
  const keyRow = allAllocs.find((row) => row.idempotencyKey === REPLAY_KEY);
  const transferKeyRow = allAllocs.find(
    (row) => row.idempotencyKey === STORED_TRANSFER_KEY,
  );
  const planRows = allAllocs.filter((row) =>
    row.idempotencyKey?.startsWith(`plan:${PLAN_KEY}:`),
  );
  const unitRow = requireValue(
    items.find((row) => row.id === fixture.unitId),
    "Missing unit item",
  );
  const bulkRow = requireValue(
    items.find((row) => row.id === fixture.bulkId),
    "Missing bulk item",
  );
  const slotStatus = (itemId: number, slot: AllocSlotId): string =>
    findLinkPair(allocs, ...ALLOCATION_KEYS, itemId, fixture.slots[slot])
      ?.status ?? "none";
  const [b1aId, b1bId] = fixture.getB1State();
  const statusById = (id: number): string =>
    allocs.find((row) => row.id === id)?.status ?? "none";
  const moveReceipt = storedMoveReceiptTag(
    moveRows.find((row) => row.idempotencyKey === MOVE_KEY)?.receiptJson,
    fixture.locTag,
  );
  const reviewed = allAllocs.find((row) => row.idempotencyKey === REVIEWED_KEY);
  const peg = requireValue(
    items.find((row) => row.id === fixture.pegId),
    "Missing peg",
  );
  const pegAllocation = allAllocs.find(
    (row) => row.stockItemId === fixture.pegId,
  );
  const sundayTransfer = allAllocs.find(
    (row) =>
      row.stockItemId === fixture.bulkId &&
      row.listingAttendeeId === fixture.slots[3] &&
      row.idempotencyKey?.startsWith("transfer:"),
  );
  const { hold, evidence } = holdEvidence(
    holds,
    live,
    transferKeyRow?.id,
    sundayTransfer?.id,
  );
  return {
    allocs,
    hold,
    pegAllocation,
    pegRevision: peg.revision,
    revision: (id: AllocItemId) =>
      id === 1 ? unitRow.revision : bulkRow.revision,
    state: {
      ...evidence,
      B1: statusById(b1aId),
      B1b: statusById(b1bId),
      B2: slotStatus(fixture.bulkId, 2),
      B3: slotStatus(fixture.bulkId, 3),
      BinPath: requireValue(bins[0], "Missing bin B2").path,
      BulkQty: bulkRow.quantity,
      BulkStatus: bulkRow.status,
      Day: today,
      KeyInit: keyRow?.initialStatus ?? "none",
      LossReview: fixture.loss.affected(),
      MoveReceipt: moveReceipt,
      Peg: pegAllocation?.status ?? "none",
      PegStatus: peg.status,
      PlanKey: planRows.length === 0 ? "none" : "approved",
      Reviewed: reviewed?.status ?? "none",
      Rows: allAllocs.length,
      SingleUnits: allAllocs.every((row) => row.quantity === 1),
      TransferKey: transferKeyRow?.status ?? "none",
      U1: slotStatus(fixture.unitId, 1),
      U2: slotStatus(fixture.unitId, 2),
      U3: slotStatus(fixture.unitId, 3),
      UnitLoc: fixture.locTag(unitRow.locationId),
      UnitMovements: moveRows.length,
      UnitStatus: unitRow.status,
    },
  };
};

export type StoredAllocationsSnapshot = Awaited<
  ReturnType<typeof storedAllocationsSnapshot>
>;
