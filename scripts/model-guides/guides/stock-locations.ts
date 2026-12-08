import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const locations = "src/shared/db/stock/locations.ts";

export const stockLocationCommands: ModelGuide = {
  badOutcome:
    "An old page clears a newer quarantine, a retired location holds stock or a child, or a command for a deleted location gives a server error.",
  cast: [
    {
      meaning:
        "One place that holds stock, such as a site or a bin. It can hold other locations.",
      term: "location",
    },
    {
      meaning: "A location that sits inside the location of the example.",
      term: "child",
    },
    {
      meaning:
        "The number the operator reads before a change. Each change of the location adds one.",
      term: "revision",
    },
    {
      meaning:
        "The number of stock records at the location. Each record is one item in this example.",
      term: "stock",
    },
    {
      meaning:
        "The result of one production command and the stored state before and after it.",
      term: "fact",
    },
  ],
  claim:
    "Each observed command gets the required verdict, in every order the model permits. A retired or deleted location holds no stock or child location.",
  limits: [
    "The facts cover one location, at most one child, and up to two items. They do not cover moves of existing stock or location paths.",
    "The model assumes that one transaction completes before the next. It does not prove database locks, HTTP status codes, or form display.",
  ],
  module: "StockLocationCommands",
  safety:
    "A stale, refused, or missing command changes no state. A status moves only as the table of moves permits. Only a retired location can be deleted.",
  steps: [
    {
      code: [{ path: locations, symbol: "stockLocationWrites" }],
      rules: ["Init", "TypeOK", "Statuses", "Events"],
      title: "Start at a new location",
      values: [
        { name: "status", value: "active" },
        { name: "hasChild", value: "FALSE" },
        { name: "stock", value: "0" },
      ],
      what: "A new location is In use. It holds no child or stock. Each status event and save carries the revision of the page.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/stock-location-commands.ts",
          symbol: "stockLocationCommandData",
        },
        { path: locations, symbol: "transitionStockLocation" },
      ],
      rules: ["ApplyCommand", "Next"],
      title: "Send any command",
      values: [{ name: "fact.action", value: "quarantine" }],
      what: "An operator sends a command. The step applies the observed result for the current status and child state. A command from an old page is one of the choices.",
    },
    {
      code: [{ path: locations, symbol: "transitionStockLocation" }],
      rules: ["ExpectedOutcome", "OwnVerdict", "Moves"],
      title: "Give each command its verdict",
      values: [
        { name: "fact.requestRevision", value: "2" },
        { name: "fact.beforeRevision", value: "3" },
        { name: "fact.outcome", value: "stale" },
      ],
      what: "An operator reads a Full bin at revision 2. Another operator puts it in quarantine at revision 3. The old Open again command is stale. The quarantine stays.",
    },
    {
      code: [{ path: locations, symbol: "deleteStockLocation" }],
      rules: ["SafeCommand", "WrittenContents", "KeptContents"],
      title: "Change only what the command names",
      values: [
        { name: "fact.afterStatus", value: "absent" },
        { name: "fact.outcome", value: "notFound" },
      ],
      what: "A written command adds one to the revision or deletes the row. A refused command changes nothing. The second of two deletes finds no row and answers not found.",
    },
    {
      code: [
        { path: locations, symbol: "transitionStockLocation" },
        { path: "src/shared/db/stock/items.ts", symbol: "stockItemWrites" },
      ],
      rules: ["NoContentsWhenClosed", "Safety"],
      title: "Keep a retired location empty",
      values: [
        { name: "status", value: "retired" },
        { name: "hasChild", value: "FALSE" },
        { name: "stock", value: "0" },
      ],
      what: "A child or stock blocks retirement. If retirement comes first, the location takes neither. If one of two items leaves, the other still blocks retirement.",
    },
  ],
  title: "Keep stock location commands safe",
};
/* jscpd:ignore-end */
