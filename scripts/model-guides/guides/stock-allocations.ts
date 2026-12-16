import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock/allocations.ts";
const allocationsDb = "src/shared/db/stock/allocations/writes.ts";
const transitionsDb = "src/shared/db/stock/allocations/transitions.ts";
const itemsDb = "src/shared/db/stock/items.ts";

export const stockAllocations: ModelGuide = {
  badOutcome:
    "An ordinary order takes over a manual hold, a failed kit transfer releases the manual hold, two customers book the same tent on overlapping days, Sunday's driver checks out a tent before Saturday's customer returns it, a lost batch item leaves stored quantity unchanged, a bulk item in maintenance accepts bookings, a replayed key spoofs a checked-out request after transition, or a replayed scanner move drops its stored skipped accessories.",
  cast: [
    {
      meaning:
        "A single serialized item (such as TENT-01) linked to one missing required accessory (PEG-01) that can hold a manual reservation, non-overlapping order reservations, or one physical check-out at a time.",
      term: "unit item",
    },
    {
      meaning:
        "A batch item (starting at quantity 2) whose manual hold, maintenance status, simultaneous demand across overlapping days, and physical check-outs must not exceed its stored quantity.",
      term: "bulk item",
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
        "Whether the slot-1 atomic manual-hold transfer replay key has committed, keeping retries idempotent even after the transferred reservation is cancelled.",
      term: "transferKey",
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
    "For each observed command, the result must return the exact verdict and update only the affected item status, location, bulk quantity, replay keys, move receipt, and slot state.",
  limits: [
    "The observations cover one unit with one missing peg, two bulk units and three fixed date slots. Each allocation takes one unit. Slot 1 has separate keys for a direct reservation, a reviewed reservation and a transfer. One scanner key records the move to B2.",
    "The model does not cover HTTP routing, stale revision conflicts, or database lock contention.",
    "Each transaction finishes before the next command starts.",
    "The plan report assumes that two stored reservations belong to one plan. It does not test the approval transaction.",
  ],
  module: "StockAllocations",
  safety:
    "A manual hold blocks ordinary assignments until explicitly transferred, and any refused transfer leaves the manual hold intact. No two overlapping slots hold active allocations on the unit item. At most one slot is physically checked out on the unit item, implying unit status checked_out. A bulk manual hold has no active order claims, bulk in maintenance has no physical check-outs, and bulk check-outs never exceed stored bulk quantity. Replays only match their original command, and a replayed scanner move preserves its stored receipt even after a later move changes live location. A refusal leaves the snapshot unchanged.",
  steps: [
    {
      code: [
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
        "BulkManualHold",
        "Overlaps",
        "BulkPeakFor",
        "BulkCheckOutExceeds",
        "UnitHasOverlap",
        "UnitEarlyCheckoutConflict",
      ],
      title:
        "Derive manual holds and align date overlap with early physical check-out",
      values: [
        { name: "Overlaps(1, 2)", value: "TRUE" },
        { name: "Overlaps(1, 3)", value: "FALSE" },
        { name: "UnitManualHold", value: "reserved with zero active orders" },
        { name: "site today", value: "Friday (2026-06-12)" },
      ],
      what: "A reserved item with zero active order claims is a manual hold. Saturday (slot 1) and Sunday (slot 3) are adjacent half-open days, so both can reserve the same unit item once transferred to an order. On Friday, checking out Sunday early occupies Friday through Saturday and conflicts with an active Saturday claim; once Sunday is out early, Saturday cannot reserve it.",
    },
    {
      code: [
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
      what: "Only transferHold replaces a manual hold with an order reservation in one step; a kit blocker keeps the hold intact, and cancelling a transferred unit lands on available (or reserved when another order holds it) without recreating the manual hold. Manual check-out keeps manual check-in available. Maintenance blocks allocations until finished, and loss lowers bulkQty.",
    },
    {
      code: [
        {
          path: "src/shared/db/stock/locations.ts",
          symbol: "stockLocationWrites",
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
      what: "Staff move SHELF while the tent is out. Return must refuse the old path and accept the new one. A scanner retry must show both paths without another movement. A reservation retry must report the cancellation. The plan report must count one cancelled reservation and one that still holds.",
    },
    {
      code: [{ path: producer, symbol: "stockAllocationsModel" }],
      rules: ["Expected", "StepPasses", "ApplyCommand", "Next"],
      title: "Compare every command outcome and post-state",
      what: "Any step selects a fact whose before snapshot matches Current, derives Verdict and Expected from the rules alone, and checks both against the observed outcome and after snapshot.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/stock/link-model.ts",
          symbol: "patchedTrailModel",
        },
      ],
      rules: ["Safety"],
      title: "Check safety and require a trace for each fault",
      what: "The checker starts at Init and checks a step from any safe state. The controls include a return to a changed path, a second movement on a retry and a false report that a cancelled reservation still holds.",
    },
  ],
  title:
    "Keep manual holds, dated reservations, replays, and physical check-outs safe",
};
/* jscpd:ignore-end */
