import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "scripts/verify-models/stock/booking-setup.ts",
    "scripts/verify-models/stock/fixtures.ts",
    "scripts/verify-models/stock/item-commands.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/stock/accessories.ts",
    "src/shared/db/stock/allocations/writes.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/db/stock/movement-writes.ts",
    "src/shared/db/stock/revision-writes.ts",
    "src/shared/stock/accessories.ts",
    "src/shared/stock/items.ts",
    "src/shared/stock/machines.ts",
    "src/shared/stock/revision.ts",
    "src/shared/stock/status-machine.ts",
    "verification/StockCommandRules.tla",
  ],
  controls: [
    ["a stale command that returns a missing item", "step", "staleCheckInData"],
    ["a retired item that returns to use", "step", "checkedInRetiredData"],
    ["a delete of an item in use", "step", "deletedInUseData"],
    ["a status change with no history", "step", "moveWithoutHistoryData"],
    ["a move of an item that is checked out", "step", "checkedOutMoveData"],
    ["a move with no history", "step", "locationMoveWithoutHistoryData"],
    ["a linked item that retires", "step", "retireLinkedData"],
    ["a second delete that fails", "step", "failedSecondDeleteData"],
  ],
  data: "stockItemCommandData",
  module: "StockItemCommands",
} as const;
/* jscpd:ignore-end */

export const stockItemVerification = modelFrom(
  () => import("#scripts/verify-models/stock/item-commands.ts"),
  model,
);
