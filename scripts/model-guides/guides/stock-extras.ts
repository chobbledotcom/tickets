import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
export const stockRecordExtras: ModelGuide = {
  badOutcome:
    "An old save clears a new choice, or a deleted record keeps a link.",
  cast: [
    { meaning: "A stock item or a stock location.", term: "record" },
    {
      meaning: "The number the operator reads before a change.",
      term: "revision",
    },
  ],
  claim:
    "A new choice survives an old save. A deleted record holds no notes, image uses, or choices.",
  limits: [
    "The facts assume that one transaction finishes before the next starts. They do not check HTTP or file storage.",
  ],
  module: "StockRecordExtras",
  safety:
    "Every fact keeps the current choice and leaves no link after a delete.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock-extras.ts",
          symbol: "stockRecordExtrasData",
        },
      ],
      rules: ["Init", "Next"],
      title: "Observe a stock record",
      what: "The model reads results from production commands for both kinds of record.",
    },
    {
      code: [
        {
          path: "src/shared/db/stock/revision-writes.ts",
          symbol: "revisionWrites",
        },
      ],
      rules: ["KeepsChoice"],
      title: "Refuse the old save",
      what: "One operator picks an option. An old form tries to clear it. The current option stays.",
    },
    {
      code: [
        {
          path: "src/shared/db/stock/revision-writes.ts",
          symbol: "clearStockRecordLinks",
        },
        { path: "src/shared/db/notes/queries.ts", symbol: "createOwnerNote" },
      ],
      rules: ["KeepsDeleted", "Safety"],
      title: "Remove the links",
      what: "The delete removes each link. A late request cannot add a note or an image use.",
    },
  ],
  title: "Keep new choices and remove old stock links",
};
/* jscpd:ignore-end */
