import { trailModelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/stock/allocations-fixture.ts",
    "scripts/verify-models/stock/allocations-moves.ts",
    "scripts/verify-models/stock/allocations-observed.ts",
    "scripts/verify-models/stock/allocations-review.ts",
    "scripts/verify-models/stock/allocations.ts",
    "scripts/verify-models/stock/booking-setup.ts",
    "scripts/verify-models/stock/fixtures.ts",
    "scripts/verify-models/stock/link-model.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/stock/allocations/guards.ts",
    "src/shared/db/stock/allocations/transitions.ts",
    "src/shared/db/stock/allocations/writes.ts",
    "src/shared/db/stock/forecast/plan-approve.ts",
    "src/shared/db/stock/forecast/reads.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/db/stock/locations.ts",
    "src/shared/db/stock/pools.ts",
    "src/shared/db/stock/scanner-ops.ts",
    "src/shared/db/stock/allocations/transition-sync.ts",
    "src/shared/db/stock/tx-writes.ts",
    "src/shared/stock/allocations/checks.ts",
    "src/shared/stock/allocations/outcome.ts",
    "src/shared/stock/allocations/rules.ts",
    "src/shared/stock/allocations/custody-calendar.ts",
    "src/shared/stock/hierarchy.ts",
    "src/shared/stock/items.ts",
    "src/shared/stock/machines.ts",
    "src/shared/stock/move-receipt.ts",
    "src/shared/stock/plan/approval.ts",
    "src/shared/stock/plan/review.ts",
    "src/shared/stock/plan/verify.ts",
  ],
  controls: [
    [
      "manual hold released before a failed kit transfer",
      "step",
      "releaseBeforeFailedTransfer",
    ],
    ["overlapping unit reservation accepted", "step", "overlapAllowed"],
    [
      "early Sunday checkout accepted while Saturday is reserved",
      "step",
      "earlyCheckoutAllowed",
    ],
    ["second simultaneous physical unit check-out", "step", "doubleCheckout"],
    [
      "bulk loss without decrementing stored quantity",
      "step",
      "lostNoDecrement",
    ],
    [
      "stale competing mark-lost decrementing bulk quantity twice",
      "step",
      "duplicateDebit",
    ],
    [
      "replayed checked_out accepted after reserved check-out",
      "step",
      "replayStatusSpoof",
    ],
    [
      "replayed move drops skipped accessories from its receipt",
      "step",
      "changeReplayReceipt",
    ],
    ["bulk reservation accepted during maintenance", "step", "bulkMaintBypass"],
    ["return to a bin after its path changed", "step", "returnToChangedPath"],
    ["a scanner retry adds a second movement", "step", "repeatMovement"],
    [
      "a retry reports a cancelled reservation as reserved",
      "step",
      "replayAsReserved",
    ],
    [
      "a transfer retry reports a cancelled transfer as reserved",
      "step",
      "replayTransferAsReserved",
    ],
    [
      "a plan retry counts a cancelled claim as reserved",
      "step",
      "reportEndedPlanClaim",
    ],
    ["a start outside the allocation domain", "initial", "invalidBefore"],
  ],
  module: "StockAllocations",
} as const;
/* jscpd:ignore-end */

export const stockAllocationsVerification = trailModelFrom(
  async () =>
    (await import("#scripts/verify-models/stock/allocations.ts"))
      .stockAllocationsModel,
  model,
);
