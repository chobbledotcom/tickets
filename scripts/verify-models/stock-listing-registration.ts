import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/stock-fixtures.ts",
    "scripts/verify-models/stock-listing-facts.ts",
    "scripts/verify-models/stock-listing-links.ts",
    "scripts/verify-models/stock-listing-observed.ts",
    "scripts/verify-models/subscriptions/environment.ts",
    "src/shared/db/stock/item-listings.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/db/stock/link-writes.ts",
    "src/shared/listings-actions.ts",
    "src/shared/stock/item-listings.ts",
    "src/shared/stock/items.ts",
  ],
  controls: [
    ["a quantity update on the wrong pair", "step", "wrongPairData"],
    ["a detach that removes a second pair", "step", "detachBothData"],
    ["a retirement with a listing link", "step", "retiredLinkedData"],
    ["a start outside the link domain", "initial", "invalidBeforeData"],
  ],
  data: "stockListingData",
  module: "StockListingLinks",
} as const;
/* jscpd:ignore-end */

export const stockListingVerification = modelFrom(
  () => import("#scripts/verify-models/stock-listing-links.ts"),
  model,
);
