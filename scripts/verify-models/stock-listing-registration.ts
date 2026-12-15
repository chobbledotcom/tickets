import { trailModelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "verification/StockLinkRules.tla",
    "scripts/verify-models/stock-booking-setup.ts",
    "scripts/verify-models/stock-fixtures.ts",
    "scripts/verify-models/stock-link-model.ts",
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
    ["a quantity update on the wrong pair", "step", "wrongPair"],
    ["a detach that removes a second pair", "step", "detachBoth"],
    ["a retirement with a listing link", "step", "retiredLinked"],
    ["a start outside the link domain", "initial", "invalidBefore"],
  ],
  module: "StockListingLinks",
} as const;
/* jscpd:ignore-end */

export const stockListingVerification = trailModelFrom(
  async () =>
    (await import("#scripts/verify-models/stock-listing-links.ts"))
      .stockListingModel,
  model,
);
