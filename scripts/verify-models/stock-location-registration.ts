import { modelFrom } from "#scripts/verify-models/spec.ts";

export const stockLocationVerification = modelFrom(
  () => import("#scripts/verify-models/stock-location-commands.ts"),
  {
    context: [
      "scripts/verify-models/stock-location-commands.ts",
      "scripts/verify-models/subscriptions/environment.ts",
      "src/shared/db/stock/locations.ts",
    ],
    controls: [
      ["a stale command that clears quarantine", "step", "staleReopenData"],
      ["a second delete that fails", "step", "failedSecondDeleteData"],
    ],
    data: "stockLocationCommandData",
    module: "StockLocationCommands",
  },
);
