import { trailModelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "verification/StockLinkRules.tla",
    "scripts/verify-models/stock-fixtures.ts",
    "scripts/verify-models/stock-kit-links.ts",
    "scripts/verify-models/stock-kit-observed.ts",
    "scripts/verify-models/stock-link-model.ts",
    "scripts/verify-models/stock-listing-facts.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/stock/accessories.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/db/stock/link-writes.ts",
    "src/shared/stock/accessories.ts",
    "src/shared/stock/items.ts",
  ],
  controls: [
    ["a transitive cycle accepted on attach", "step", "cycleLink"],
    ["a second parent packing the same accessory", "step", "doublePacked"],
    ["an option update written to the wrong edge", "step", "wrongEdge"],
    ["a retirement with an active kit link", "step", "retiredLinked"],
    ["a cyclic start outside the kit domain", "initial", "invalidBefore"],
  ],
  module: "StockKitLinks",
} as const;
/* jscpd:ignore-end */

export const stockKitVerification = trailModelFrom(
  async () =>
    (await import("#scripts/verify-models/stock-kit-links.ts")).stockKitModel,
  model,
);
