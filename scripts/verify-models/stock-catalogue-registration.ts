import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "verification/ModelRules.tla",
    "scripts/verify-models/stock-catalogue-impact.ts",
    "src/shared/stock/catalogue-impact.ts",
    "src/shared/sha256.ts",
  ],
  controls: [
    ["acceptance without a review", "step", "unreviewedData"],
    ["acceptance for a different booking", "step", "otherBookingData"],
    ["acceptance for a different kit", "step", "otherKitData"],
    ["refusal of the exact review", "step", "refusedReviewData"],
    ["an old preview after quantities change", "step", "oldPreviewData"],
  ],
  data: "catalogueImpactData",
  module: "StockCatalogueImpact",
} as const;
/* jscpd:ignore-end */

export const stockCatalogueVerification = modelFrom(
  () => import("#scripts/verify-models/stock-catalogue-impact.ts"),
  model,
);
