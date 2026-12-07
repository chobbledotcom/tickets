import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "scripts/verify-models/stock-location-commands.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/stock/locations.ts",
    "src/shared/stock/commands.ts",
    "src/shared/stock/machines.ts",
  ],
  controls: [
    ["a stale command that clears quarantine", "step", "staleReopenData"],
    ["a second delete that fails", "step", "failedSecondDeleteData"],
  ],
  data: "stockLocationCommandData",
  module: "StockLocationCommands",
} as const;
/* jscpd:ignore-end */

export const stockLocationVerification = modelFrom(
  () => import("#scripts/verify-models/stock-location-commands.ts"),
  model,
);
