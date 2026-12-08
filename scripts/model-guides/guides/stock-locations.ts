import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const locations = "src/shared/db/stock/locations.ts";

export const stockLocationCommands: ModelGuide = {
  badOutcome:
    "An old page clears a newer quarantine, a retired location holds a location, or a command for a deleted location gives a server error.",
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
        "The result of one production command and the stored state before and after it.",
      term: "fact",
    },
  ],
  claim:
    "Each status event, save, and delete gets the verdict that the rules require, in every order. A retired or deleted location holds no location.",
  limits: [
    "The facts cover one location with at most one child at the start. They do not cover the paths of the tree or the kinds of location.",
    "The model assumes that one transaction completes before the next. It does not prove database locks, HTTP status codes, or form display.",
  ],
  module: "StockLocationCommands",
  safety:
    "A stale, refused, or missing command changes no state. A status moves only as the table of moves permits. Only a retired location can be deleted.",
  steps: [
    {
      code: [{ path: locations, symbol: "stockLocationWrites" }],
      rules: ["Init", "TypeOK", "Statuses", "Events", "RevisionActions"],
      title: "Start at a new location",
      values: [
        { name: "status", value: "active" },
        { name: "hasChild", value: "FALSE" },
      ],
      what: "A new location is In use and holds no location. Each status event and each save carries the revision of the page.",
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
      rules: ["ExpectedOutcome", "Moves", "Permitted"],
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
      rules: ["SafeCommand", "WrittenEffect"],
      title: "Change only what the command names",
      values: [
        { name: "fact.afterStatus", value: "absent" },
        { name: "fact.outcome", value: "not-found" },
      ],
      what: "A written command adds one to the revision or deletes the row. A refused command changes nothing. The second of two deletes finds no row and answers not found.",
    },
    {
      code: [{ path: locations, symbol: "transitionStockLocation" }],
      rules: ["NoChildWhenClosed", "Safety"],
      title: "Keep a retired location empty",
      values: [
        { name: "status", value: "retired" },
        { name: "hasChild", value: "FALSE" },
      ],
      what: "A location with a child cannot retire. A retired location takes no child. Thus no retired or deleted location holds a location.",
    },
  ],
  title: "Keep stock location commands safe",
};
/* jscpd:ignore-end */
