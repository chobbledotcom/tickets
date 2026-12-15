import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock-allocations.ts";
const allocationsDb = "src/shared/db/stock/allocations.ts";
const transitionsDb = "src/shared/db/stock/allocation-transitions.ts";
const itemsDb = "src/shared/db/stock/items.ts";

export const stockAllocations: ModelGuide = {
  badOutcome:
    "Two customers book the same tent on overlapping days, Sunday's driver checks out a tent before Saturday's customer returns it, a lost batch item leaves stored quantity unchanged, a bulk item in maintenance accepts bookings, or a replayed key spoofs a checked-out request after transition.",
  cast: [
    {
      meaning:
        "A single serialized item (such as TENT-01) that can hold non-overlapping reservations but only one physical check-out at a time.",
      term: "unit item",
    },
    {
      meaning:
        "A batch item (starting at quantity 2) whose simultaneous demand across overlapping days and physical check-outs must not exceed its stored quantity, and whose maintenance status blocks allocations.",
      term: "bulk item",
    },
    {
      meaning:
        "One of three dated customer order lines: slot 1 (Saturday), slot 2 (Saturday to Sunday), and slot 3 (Sunday). Slots 1 and 3 are adjacent and do not overlap.",
      term: "slot",
    },
    {
      meaning:
        "The initial creation status recorded on the slot-1 idempotency key so replays match the original creation request rather than the current transitioned status.",
      term: "keyInit",
    },
    {
      meaning:
        "The stored unit status, bulk status and quantity, active allocation status on every slot, and replay key initial status at one point in time.",
      term: "snapshot",
    },
  ],
  claim:
    "For each observed command, the result must return the exact verdict and update only the affected item status, bulk quantity, replay key, and slot state.",
  limits: [
    "The observations cover one unit item, one bulk item starting at quantity 2, allocation quantity 1, one replay key on slot 1, and three fixed date slots.",
    "The model does not cover kit accessories, HTTP routing, stale revision conflicts, or database lock contention.",
    "Each transaction finishes before the next command starts.",
  ],
  module: "StockAllocations",
  safety:
    "No two overlapping slots hold active allocations on the unit item. At most one slot is physically checked out on the unit item, matching unit status checked_out. Bulk in maintenance has no physical check-outs, and bulk check-outs never exceed stored bulk quantity. Replays only match the original creation status. A refusal leaves the snapshot unchanged.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock-allocations-observed.ts",
          symbol: "observeAllocations",
        },
      ],
      rules: [
        "UnitStatuses",
        "BulkStatuses",
        "SlotStates",
        "KeyInitStates",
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
        { name: "bulkQty", value: "2" },
        { name: "keyInit", value: "none" },
      ],
      what: "Both items start available, the bulk item starts at quantity 2, and no active allocations or replay keys exist. The producer runs each command against the real database and records the snapshot before and after the call.",
    },
    {
      code: [
        { path: allocationsDb, symbol: "allocateStockToBooking" },
        {
          path: "src/shared/stock/allocations.ts",
          symbol: "checkNewAllocationForItem",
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
        "BulkOut",
        "Overlaps",
        "BulkPeakFor",
        "UnitHasOverlap",
      ],
      title: "Separate date overlap from physical check-out",
      values: [
        { name: "Overlaps(1, 2)", value: "TRUE" },
        { name: "Overlaps(1, 3)", value: "FALSE" },
      ],
      what: "Saturday (slot 1) and Sunday (slot 3) are adjacent half-open days, so both can reserve the same unit item. Slot 2 spans Saturday and Sunday, so it overlaps both and is refused when either holds the unit. Bulk checks peak simultaneous demand across overlapping days.",
    },
    {
      code: [
        { path: transitionsDb, symbol: "transitionStockAllocations" },
        { path: itemsDb, symbol: "transitionStockItem" },
      ],
      rules: [
        "UnitOverlapVerdict",
        "UnitCheckoutVerdict",
        "TerminalVerdict",
        "BulkCapacityVerdict",
        "ReplayVerdict",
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
      title: "Synchronise status, maintenance, replay identity, and loss",
      values: [
        {
          name: "replayCheckedOut after checkOut",
          value: "idempotency_conflict",
        },
        { name: "bulk reserve in maintenance", value: "item_unavailable" },
        { name: "markLost on bulk", value: "bulkQty -> bulkQty - 1" },
      ],
      what: "Checking out slot 1 locks the unit physically while preserving replay identity against initial_status reserved. Maintenance on either item is refused while checked out and blocks new allocations until finished. Returning restores reserved when future reservations remain, and marking lost sets missing or lowers bulkQty.",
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
          path: "scripts/verify-models/stock-link-model.ts",
          symbol: "patchedTrailModel",
        },
      ],
      rules: ["Safety"],
      title: "Verify safety and reject all six negative controls",
      what: "The checker verifies Init and inductive steps from any safe state. Six controls must produce counterexamples: an accepted overlapping unit reservation, a second simultaneous physical check-out, a bulk loss that leaves bulkQty unchanged, a spoofed replay after transition, a bulk reservation during maintenance, and a start outside the domain.",
    },
  ],
  title: "Keep dated reservations, replays, and physical check-outs safe",
};
/* jscpd:ignore-end */
