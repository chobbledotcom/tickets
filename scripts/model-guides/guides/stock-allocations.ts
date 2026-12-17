import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock/allocations.ts";
const allocationsDb = "src/shared/db/stock/allocations/writes.ts";
const transitionsDb = "src/shared/db/stock/allocations/transitions.ts";
const itemsDb = "src/shared/db/stock/items.ts";

export const stockAllocations: ModelGuide = {
  badOutcome:
    "A transfer takes the wrong hold or leaves a partial kit. Expiry frees both chairs instead of one. Staff approve a plan over a live hold, record a loss after its impact changes or lend a chair that has not come back. A retry changes the stock twice.",
  cast: [
    {
      meaning:
        "The tent has one required peg. The peg starts missing. After staff find it, they can transfer the tent and peg together.",
      term: "unit item",
    },
    {
      meaning:
        "The batch starts with two chairs. A loss leaves one chair. The orders stay in place even if they now need more chairs than the store has.",
      term: "bulk item",
    },
    {
      meaning:
        "A named hold takes one unit through its last site day. The item status does not change. Hold history links a transfer to its order assignment.",
      term: "hold",
    },
    {
      meaning:
        "The number of orders at risk for the selected item when staff last checked the effect of a loss.",
      term: "loss review",
    },
    {
      meaning:
        "One of three dated customer order lines: slot 1 (Saturday), slot 2 (Saturday to Sunday), and slot 3 (Sunday). Slots 1 and 3 are adjacent and do not overlap.",
      term: "slot",
    },
    {
      meaning:
        "The initial creation status recorded on the slot-1 ordinary replay key so replays match the original creation request rather than the current transitioned status.",
      term: "keyInit",
    },
    {
      meaning:
        "The live status of the slot-1 manual-hold transfer key, so a retry after cancellation reports the transfer and its cancelled status without reserving again.",
      term: "transferKey",
    },
    {
      meaning:
        "Whether the 3-slot weekend plan approval key has committed in SQLite, so replaying approveStockPlan after cancelling one slot reports the live status counts without creating new claims.",
      term: "planKey",
    },
    {
      meaning:
        "The bin of the unit and the stored move receipt. The receipt must still name SITE/SHELF/B2 after SHELF moves to DEPOT.",
      term: "unitLoc and moveReceipt",
    },
    {
      meaning:
        "The stored unit status, live location, bulk status and quantity, active allocation status on every slot, move receipt, and replay keys at one point in time.",
      term: "snapshot",
    },
  ],
  claim:
    "Each command must give the exact verdict. It can change only the reviewed claims, their stock, location, receipt or history.",
  limits: [
    "The observations cover one unit with one missing peg, one pooled bulk item of quantity two, and three fixed date slots. Each allocation takes one unit. Slot 1 has separate keys for a direct reservation, a reviewed reservation, and a transfer; the pooled bulk item runs one 3-slot plan approval and replay; one scanner key records the move to B2.",
    "The clock moves from Friday to Sunday. The evidence does not cover HTTP permissions, concurrent transactions or browser timing.",
    "Each transaction finishes before the next command starts.",
  ],
  module: "StockAllocations",
  safety:
    "The same tent cannot go to two customers at once. A transfer replaces one live hold with the full kit or changes nothing. Expiry frees only the quantity on that hold. A late return or a loss can expose a shortage. No checkout can exceed physical stock. Loss needs a current review. Refusals and retries keep the full snapshot. A retry reports the original operation and the current result.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock/allocations-fixture.ts",
          symbol: "prepareAllocationsFixture",
        },
        {
          path: "scripts/verify-models/stock/allocations-observed.ts",
          symbol: "observeAllocations",
        },
        {
          path: "scripts/verify-models/stock/allocations-moves.ts",
          symbol: "sendObservedMove",
        },
      ],
      rules: [
        "UnitStatuses",
        "UnitLocs",
        "BulkStatuses",
        "SlotStates",
        "KeyInitStates",
        "TransferKeyStates",
        "PlanKeyStates",
        "MoveReceipts",
        "BinPaths",
        "Slots",
        "Items",
        "StateSpace",
        "Snapshot",
        "Before",
        "After",
        "CommandInScope",
        "FactDomain",
        "Init",
      ],
      title: "Start with one unit item, one bulk item, and three dated slots",
      values: [
        { name: "unitStatus, bulkStatus", value: "available" },
        { name: "unitLoc", value: "home" },
        { name: "bulkQty", value: "2" },
        { name: "keyInit, transferKey, moveReceipt", value: "none" },
        { name: "UnitMovements", value: "1" },
      ],
      what: "Both items start available at home, the unit links one missing required accessory, the bulk item starts at quantity 2, and no active allocations, move receipt, or replay keys exist. The producer runs each command against the real database and records the snapshot before and after the call.",
    },
    {
      code: [
        { path: "src/shared/db/stock/holds.ts", symbol: "createStockHold" },
        { path: "src/shared/db/stock/holds.ts", symbol: "releaseStockHold" },
        {
          path: "src/shared/db/stock/hold-reads.ts",
          symbol: "activeHoldsQuery",
        },
        {
          path: "scripts/verify-models/stock/allocations-claims.ts",
          symbol: "holdEvidence",
        },
        { path: allocationsDb, symbol: "allocateStockToBooking" },
        { path: allocationsDb, symbol: "commitReviewedStockAssignment" },
        {
          path: "src/shared/stock/allocations/checks.ts",
          symbol: "checkNewAllocationForItem",
        },
        {
          path: "src/shared/stock/allocations/checks.ts",
          symbol: "checkTransferHoldForItem",
        },
        {
          path: "src/shared/stock/allocations/custody-calendar.ts",
          symbol: "findAllocationCapacityConflict",
        },
      ],
      rules: [
        "IsActive",
        "OneIf",
        "CountReserved",
        "CountOut",
        "CountActive",
        "UnitSlot",
        "BulkSlot",
        "UnitReserved",
        "UnitOut",
        "BulkSatActive",
        "BulkActive",
        "BulkOut",
        "UnitManualHold",
        "BulkHeld",
        "Overlaps",
        "BulkPeakFor",
        "BulkCheckOutExceeds",
        "UnitHasOverlap",
        "UnitEarlyCheckoutConflict",
      ],
      title: "Count live holds and check custody on each site day",
      values: [
        { name: "Overlaps(1, 2)", value: "TRUE" },
        { name: "Overlaps(1, 3)", value: "FALSE" },
        { name: "Live chairs on hold on Friday", value: "2" },
        { name: "Live chairs on hold on Saturday", value: "1" },
      ],
      what: "One hold ends on Friday. Its retry cannot revive it. The weekend hold still blocks approval until staff release it. Saturday and Sunday can share a tent. An early Sunday checkout also needs the tent on Saturday. An overdue Saturday loan still uses a chair on Sunday.",
    },
    {
      code: [
        {
          path: "src/shared/db/stock/allocations/reads.ts",
          symbol: "loadStockAllocationLossImpact",
        },
        {
          path: "src/shared/db/stock/allocations/loss.ts",
          symbol: "reviewAllocationLoss",
        },
        {
          path: "scripts/verify-models/stock/allocations-claims.ts",
          symbol: "lossReview",
        },
        { path: transitionsDb, symbol: "transitionStockAllocations" },
        { path: itemsDb, symbol: "transitionStockItem" },
        { path: "src/shared/db/stock/scanner-ops.ts", symbol: "moveStockItem" },
        {
          path: "src/shared/stock/move-receipt.ts",
          symbol: "parseStoredMoveReceipt",
        },
      ],
      rules: [
        "BulkTargetState",
        "TargetsBulkB1",
        "WrittenBulkB1b",
        "UnitOverlapVerdict",
        "UnitCheckoutVerdict",
        "UnitManualVerdict",
        "MaintVerdict",
        "Impact",
        "TerminalVerdict",
        "BulkCapacityVerdict",
        "ReplayVerdict",
        "UnitMoveVerdict",
        "UnitVerdict",
        "BulkVerdict",
        "Verdict",
        "NextSlotState",
        "WrittenUnitSlot",
        "WrittenBulkSlot",
        "WrittenUnitStatus",
        "WrittenBulkStatus",
        "ValidAllocations",
      ],
      title:
        "Enforce atomic transfers, manual check-in, maintenance, replay, and loss",
      values: [
        { name: "ordinary reserve on manual hold", value: "manual_hold" },
        { name: "failed kit transfer", value: "kit_blocked (hold kept)" },
        {
          name: "replayCheckedOut after checkOut",
          value: "idempotency_conflict",
        },
        { name: "markLost on bulk", value: "bulkQty -> bulkQty - 1" },
      ],
      what: "A missing peg blocks the transfer and leaves the hold intact. When staff find the peg, the transfer creates two rows. Cancellation does not restore the hold. On Saturday a second Sunday order changes the impact of a loss. Staff must review both orders before they record the loss. A retry cannot debit the batch again.",
    },
    {
      code: [
        {
          path: "src/shared/db/stock/locations.ts",
          symbol: "stockLocationWrites",
        },
        {
          path: "src/shared/db/stock/forecast/plan-approve.ts",
          symbol: "approveStockPlan",
        },
        {
          path: "src/shared/stock/allocations/outcome.ts",
          symbol: "stockCommandOutcome",
        },
        {
          path: "src/shared/db/stock/tx-writes.ts",
          symbol: "movementStatementsFor",
        },
      ],
      rules: ["MoveReplayVerdict", "WrittenMovements"],
      title: "Check the old receipt against the current bin and order",
      values: [
        { name: "Receipt path", value: "SITE/SHELF/B2" },
        { name: "Current path", value: "DEPOT/SHELF/B2" },
        { name: "Movement count before and after the retry", value: "5" },
      ],
      what: "Staff move SHELF while the tent is out. Return checks status before bin path, refuses the old path, and accepts the new one. A scanner retry shows both paths without another movement. Reservation and transfer retries report cancellation. Replaying a real 3-slot approveStockPlan after cancelling one slot reports one cancelled and two reserved claims.",
    },
    {
      code: [{ path: producer, symbol: "stockAllocationsModel" }],
      rules: [
        "AddedRows",
        "NextKeyStatus",
        "Expected",
        "StepPasses",
        "ApplyCommand",
        "Next",
      ],
      title: "Compare every command outcome and post-state",
      what: "Any step selects a fact whose before snapshot matches Current, derives Verdict and Expected from the rules alone, and checks both against the observed outcome and after snapshot.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/stock/link-model.ts",
          symbol: "linkTrailModel",
        },
      ],
      rules: ["Safety"],
      title: "Check safety and require a trace for each fault",
      what: "The checker starts at Init and checks a step from any safe state. One control sends a fresh loss token to the real write without a new operator review. The write succeeds. The model rejects the change. Other controls omit the peg, free two chairs, or check out an overdue chair.",
    },
  ],
  title:
    "Keep manual holds, dated reservations, replays, and physical check-outs safe",
};
/* jscpd:ignore-end */
