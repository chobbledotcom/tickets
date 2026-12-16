// test-groups: run-alone
import { allocationExamples } from "./allocations-examples.ts";
import { describeLinkEvidence } from "./command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const outcomes = {
  approvePlan: ["written"],
  cancelAlloc: ["refused", "written"],
  checkOut: [
    "date_conflict",
    "insufficient_quantity",
    "item_checked_out",
    "item_unavailable",
    "written",
  ],
  checkoutNow: [
    "date_conflict",
    "insufficient_quantity",
    "item_checked_out",
    "item_unavailable",
    "manual_hold",
    "written",
  ],
  finishMaint: ["written"],
  manualCheckIn: ["written"],
  manualCheckout: ["written"],
  manualRelease: ["has_active_allocations", "written"],
  manualReserve: ["has_active_allocations", "written"],
  markLost: ["written"],
  moveKey: ["written"],
  moveLater: ["written"],
  moveShelf: ["written"],
  replayCheckedOut: ["idempotency_conflict"],
  replayMove: [
    "replayed_b2_SITE/SHELF/B2_m0_p0_snot_movable_now_DEPOT/SHELF/B2",
    "replayed_b2_SITE/SHELF/B2_m0_p0_snot_movable_now_SITE/B3",
  ],
  replayMoveConflict: ["idempotency_conflict"],
  replayPlan: ["replayed_plan_cancelled:1,reserved:2"],
  replayReserved: ["replayed"],
  replayReviewed: ["replayed_reserved_cancelled"],
  replayTransfer: ["replayed_transferred_cancelled"],
  reserve: [
    "date_conflict",
    "insufficient_quantity",
    "item_unavailable",
    "manual_hold",
    "written",
  ],
  reserveKey: ["written"],
  reserveReviewed: ["manual_hold", "written"],
  returnAfterLost: ["stale"],
  returnAlloc: ["refused", "written"],
  returnReviewed: ["refused", "return_destination_changed", "written"],
  staleMarkLost: ["stale"],
  startMaint: ["has_active_allocations", "written"],
  transferHold: ["not_manual_hold", "written"],
  transferHoldFailKit: ["kit_blocked"],
  transferHoldKey: ["written"],
};

const controls = [
  [
    {
      action: "transferHoldFailKit",
      item: 1,
      outcome: "kit_blocked",
      slot: 1,
    },
    { afterUnitStatus: "available" },
  ],
  [
    { action: "reserve", item: 1, outcome: "date_conflict", slot: 2 },
    { afterU2: "reserved", outcome: "written" },
  ],
  [
    { action: "checkOut", item: 1, outcome: "date_conflict", slot: 3 },
    {
      afterU3: "checked_out",
      afterUnitStatus: "checked_out",
      outcome: "written",
    },
  ],
  [
    { action: "checkOut", item: 1, outcome: "item_checked_out", slot: 3 },
    { afterU3: "checked_out", outcome: "written" },
  ],
  [
    { action: "markLost", item: 2, outcome: "written", slot: 1 },
    { afterBulkQty: 2 },
  ],
  [
    { action: "staleMarkLost", item: 2, outcome: "stale", slot: 1 },
    { afterBulkQty: 0, outcome: "written" },
  ],
  [
    {
      action: "replayCheckedOut",
      item: 1,
      outcome: "idempotency_conflict",
      slot: 1,
    },
    { outcome: "replayed" },
  ],
  [
    {
      action: "replayMove",
      item: 1,
      outcome: "replayed_b2_SITE/SHELF/B2_m0_p0_snot_movable_now_SITE/B3",
      slot: 0,
    },
    { outcome: "replayed_b2_SITE/SHELF/B2_m0_p0_s_now_SITE/B3" },
  ],
  [
    { action: "reserve", item: 2, outcome: "item_unavailable", slot: 1 },
    { afterB1: "reserved", outcome: "written" },
  ],
  [
    { action: "returnReviewed", outcome: "return_destination_changed" },
    {
      afterU1: "none",
      afterUnitMovements: 6,
      afterUnitStatus: "available",
      outcome: "written",
    },
  ],
  [{ action: "replayMove", beforeUnitLoc: "b2" }, { afterUnitMovements: 6 }],
  [
    { action: "replayReviewed", beforeReviewed: "cancelled" },
    { outcome: "replayed_reserved_reserved" },
  ],
  [
    { action: "replayTransfer", beforeTransferKey: "cancelled" },
    { outcome: "replayed_transferred_reserved" },
  ],
  [
    { action: "replayPlan", beforePlanKey: "approved" },
    { outcome: "replayed_plan_reserved:3" },
  ],
  [
    {
      action: "manualCheckout",
      beforeUnitStatus: "available",
      item: 1,
      slot: 0,
    },
    { beforeBulkQty: 3 },
  ],
] as const;
/* jscpd:ignore-end */

describeLinkEvidence("stock allocation", {
  controls,
  examples: allocationExamples,
  factSet: "AllocFacts",
  initial: [
    "none",
    "none",
    "none",
    "none",
    2,
    "available",
    "none",
    "none",
    "none",
    "none",
    "none",
    "none",
    "home",
    "available",
    "SITE/SHELF/B2",
    "none",
    "none",
    1,
  ],
  keys: [
    "B1",
    "B1b",
    "B2",
    "B3",
    "BulkQty",
    "BulkStatus",
    "KeyInit",
    "MoveReceipt",
    "TransferKey",
    "U1",
    "U2",
    "U3",
    "UnitLoc",
    "UnitStatus",
    "BinPath",
    "PlanKey",
    "Reviewed",
    "UnitMovements",
  ],
  module: "StockAllocations",
  outcomes,
});
