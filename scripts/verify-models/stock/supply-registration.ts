import { trailModelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/stock/fixtures.ts",
    "scripts/verify-models/stock/link-model.ts",
    "scripts/verify-models/stock/supply.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/stock/hold-reads.ts",
    "src/shared/db/stock/holds.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/stock/holds.ts",
    "src/shared/stock/primitives.ts",
    "src/shared/timezone.ts",
  ],
  controls: [
    ["two holds that exceed the batch", "step", "duplicate"],
    ["a hold for fewer units than the request", "step", "partial"],
    ["held units that leave the warehouse", "step", "removed"],
    ["a release that leaves the hold open", "step", "missedRelease"],
    ["a hold that ends on its last day", "step", "earlyExpiry"],
    ["a hold that lasts an extra day", "step", "lateExpiry"],
    ["a negative count of held units", "initial", "invalidBefore"],
  ],
  module: "StockSupplyConservation",
} as const;
/* jscpd:ignore-end */

// Registry reads must not load the database or the clock.
export const stockSupplyVerification = trailModelFrom(
  async () =>
    (await import("#scripts/verify-models/stock/supply.ts")).stockSupplyModel,
  model,
);
