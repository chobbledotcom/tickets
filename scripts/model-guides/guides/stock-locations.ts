import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
export const stockLocationCommands: ModelGuide = {
  badOutcome:
    "An old page clears a newer quarantine, or the second delete gives a server error.",
  cast: [
    {
      meaning: "One place that holds stock. This example uses one empty bin.",
      term: "location",
    },
    {
      meaning:
        "The number the operator reads before a change. A status change adds one.",
      term: "revision",
    },
    {
      meaning:
        "The result of a production command and the stored state before and after it.",
      term: "fact",
    },
  ],
  claim:
    "An old command cannot clear a newer quarantine. A delete that loses the race returns not found.",
  limits: [
    "The facts cover one bin and three stored example revisions. They do not cover the entire warehouse tree.",
    "The model assumes that one transaction completes before the next. It does not prove database locks, HTTP status codes, or form display.",
  ],
  module: "StockLocationCommands",
  safety:
    "A stale or missing command changes no state. Only a retired location can be deleted.",
  steps: [
    {
      code: [
        {
          path: "src/shared/db/stock/locations.ts",
          symbol: "transitionStockLocation",
        },
      ],
      rules: ["Init", "TypeOK", "ReadForReopen"],
      title: "Read a full bin",
      values: [{ name: "revision", value: "2" }],
      what: "The bin is Full at revision 2. One operator remembers that revision to open it again.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/stock-location-commands.ts",
          symbol: "stockLocationCommandData",
        },
      ],
      rules: ["ApplyCommand", "SafeCommand"],
      title: "Refuse the old command",
      values: [
        { name: "seenRevision", value: "2" },
        { name: "revision", value: "3" },
      ],
      what: "Another operator puts the bin in quarantine at revision 3. The old command names revision 2. It changes nothing.",
    },
    {
      code: [
        {
          path: "src/shared/db/stock/locations.ts",
          symbol: "deleteStockLocation",
        },
      ],
      rules: ["ReadForDelete", "Safety", "Next"],
      title: "Delete the bin once",
      values: [{ name: "pendingDeletes", value: "2" }],
      what: "Both requests read the retired bin. The first deletes it. The second finds no row and changes nothing.",
    },
  ],
  title: "Keep newer stock location changes",
};
/* jscpd:ignore-end */
