import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "scripts/verify-models/stock-fixtures.ts",
    "scripts/verify-models/stock-location-commands.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/db/stock/locations.ts",
    "src/shared/db/stock/revision-writes.ts",
    "src/shared/stock/commands.ts",
    "src/shared/stock/machines.ts",
    "src/shared/stock/revision.ts",
    "src/shared/stock/status-machine.ts",
    "verification/StockCommandRules.tla",
  ],
  controls: [
    ["a stale command that clears quarantine", "step", "staleReopenData"],
    ["a second delete that fails", "step", "failedSecondDeleteData"],
    ["a location that retires with a child", "step", "retiredWithChildData"],
    ["a retired location that takes a child", "step", "childOfRetiredData"],
    ["a retired location that opens again", "step", "reopenedRetiredData"],
    ["a delete of a location in use", "step", "deletedInUseData"],
    ["a location that retires with stock", "step", "retiredWithStockData"],
    ["stock that enters a retired location", "step", "stockOfRetiredData"],
  ],
  data: "stockLocationCommandData",
  module: "StockLocationCommands",
} as const;
/* jscpd:ignore-end */

export const stockLocationVerification = modelFrom(
  () => import("#scripts/verify-models/stock-location-commands.ts"),
  model,
);
