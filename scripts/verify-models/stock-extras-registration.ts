import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const model = {
  context: [
    "scripts/verify-models/stock-extras.ts",
    "scripts/verify-models/stock-fixtures.ts",
    "src/shared/db/image-selection.ts",
    "src/shared/db/images.ts",
    "src/shared/db/notes/queries.ts",
    "src/shared/db/stock/items.ts",
    "src/shared/db/stock/locations.ts",
    "src/shared/db/stock/revision-writes.ts",
    "src/shared/stock/targets.ts",
  ],
  controls: [
    ["an old save that clears a new choice", "step", "staleChoiceData"],
    ["an image use that survives a delete", "step", "leftoverImageData"],
    ["a note that arrives after a delete", "step", "lateNoteData"],
  ],
  data: "stockRecordExtrasData",
  module: "StockRecordExtras",
} as const;
/* jscpd:ignore-end */

export const stockExtrasVerification = modelFrom(
  () => import("#scripts/verify-models/stock-extras.ts"),
  model,
);
