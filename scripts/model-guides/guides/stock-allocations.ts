import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock-allocations.ts";
const allocationsDb = "src/shared/db/stock/allocations.ts";
const transitionsDb = "src/shared/db/stock/allocation-transitions.ts";
const itemsDb = "src/shared/db/stock/items.ts";

export const stockAllocations: ModelGuide = {
  badOutcome:
    "Two customers book the same tent on overlapping days, or Sunday's driver checks out a tent before Saturday's customer returns it, or a lost batch item leaves stored quantity unchanged.",
  cast: [
    {
      meaning:
        "A single serialized item (such as TENT-01) that can hold non-overlapping reservations but only one physical check-out at a time.",
      term: "unit item",
    },
    {
      meaning:
        "A batch item (starting at quantity 2) whose simultaneous demand across overlapping days and physical check-outs must not exceed its stored quantity.",
      term: "bulk item",
    },
    {
      meaning:
        "One of three dated customer order lines: slot 1 (Saturday), slot 2 (Saturday to Sunday), and slot 3 (Sunday). Slots 1 and 3 are adjacent and do not overlap.",
      term: "slot",
    },
    {
      meaning:
        "The stored unit status, bulk quantity, and active allocation status on every slot at one point in time.",
      term: "snapshot",
    },
  ],
  claim:
    "For each observed command, the result must return the exact verdict and update only the affected item status, bulk quantity, and slot state.",
  limits: [
    "The observations cover one unit item, one bulk item starting at quantity 2, allocation quantity 1, and three fixed date slots.",
    "The model does not cover kit accessories, HTTP routing, stale revision conflicts, or database lock contention.",
    "Each transaction finishes before the next command starts.",
  ],
  module: "StockAllocations",
  safety:
    "No two overlapping slots hold active allocations on the unit item. At most one slot is physically checked out on the unit item, matching unit status checked_out. Bulk physical check-outs never exceed stored bulk quantity. A refusal leaves the snapshot unchanged.",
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
        "SlotStates",
        "Slots",
        "Items",
        "Snapshot",
        "Before",
        "After",
        "Current",
        "CommandInScope",
        "FactDomain",
        "Init",
      ],
      title: "Start with one unit item, one bulk item, and three dated slots",
      values: [
        { name: "unitStatus", value: "available" },
        { name: "bulkQty", value: "2" },
        { name: "u1, u2, u3", value: "none" },
      ],
      what: "The unit item starts available and the bulk item starts at quantity 2 with no active allocations. The producer runs each command against the real database and records the snapshot before and after the call.",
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
        "UnitVerdict",
        "BulkVerdict",
        "Verdict",
        "NextSlotState",
        "WrittenUnitSlot",
        "WrittenBulkSlot",
        "WrittenUnitStatus",
        "ValidAllocations",
      ],
      title: "Synchronise unit status and bulk quantity on handovers and loss",
      values: [
        {
          name: "returnAlloc with u3 reserved",
          value: "unitStatus -> reserved",
        },
        { name: "markLost on unit", value: "unitStatus -> missing" },
        { name: "markLost on bulk", value: "bulkQty -> bulkQty - 1" },
      ],
      what: "Checking out slot 1 locks the unit physically so slot 3 cannot check out until slot 1 returns. Returning slot 1 restores unit status to reserved because slot 3 still holds a future reservation. Maintenance is allowed while only future reservations exist and restores reserved on finish. Marking a unit lost sets missing; marking bulk lost lowers bulkQty.",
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
          symbol: "linkTrailModel",
        },
      ],
      rules: ["Safety"],
      title: "Verify safety and reject all four negative controls",
      what: "The checker verifies Init and inductive steps from any safe state. Four controls must produce counterexamples: an accepted overlapping unit reservation, a second simultaneous physical check-out, a bulk loss that leaves bulkQty unchanged, and a start outside the domain.",
    },
  ],
  title: "Keep dated reservations and physical check-outs safe",
};
/* jscpd:ignore-end */
