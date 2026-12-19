import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const items = "src/shared/db/stock/items.ts";

export const stockItemCommands: ModelGuide = {
  badOutcome:
    "An old page changes an item that another operator saved, a retired item returns to use, an item that is away moves, a change leaves no history row, or a delete removes an item that is not retired.",
  cast: [
    {
      meaning: "One thing that the warehouse records, such as a tent.",
      term: "item",
    },
    {
      meaning:
        "The number the operator reads before a change. Each change of the item adds one.",
      term: "revision",
    },
    {
      meaning:
        "The list of rows that says what happened to an item. Each status change and each move adds one row.",
      term: "history",
    },
    {
      meaning:
        "The result of one production command and the stored state before and after it.",
      term: "fact",
    },
  ],
  claim:
    "Each observed command gets the required verdict, in every order the model permits. Each status change adds one history row that names both statuses. Each move adds one row that names both locations.",
  limits: [
    "The facts cover one item, two locations that are in use, and one kit link. They do not cover which locations take an item, quantities, or multi-hop kit graphs.",
    "The item has no hold. Reserved describes availability, not a change of physical status.",
    "The model assumes that one transaction completes before the next. It does not prove database locks, HTTP status codes, or form display.",
  ],
  module: "StockItemCommands",
  safety:
    "A stale, refused, or missing command changes no state. A status moves only as the table of moves permits. Only an item in the warehouse moves. Only a retired item can be deleted.",
  steps: [
    {
      code: [
        { path: items, symbol: "stockItemWrites" },
        {
          path: "src/shared/db/stock/allocations/writes.ts",
          symbol: "allocateStockToBooking",
        },
      ],
      rules: ["Init", "TypeOK", "Statuses", "Events"],
      title: "Start at a new item",
      values: [{ name: "status", value: "available" }],
      what: "A new item is Available. An order reservation puts the item in Reserved. An item event cannot create or release a hold.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/stock/item-commands.ts",
          symbol: "stockItemCommandData",
        },
        { path: items, symbol: "transitionStockItem" },
      ],
      rules: ["ApplyCommand", "Next"],
      title: "Send any command",
      values: [{ name: "fact.action", value: "check_out" }],
      what: "An operator sends a command. The step applies the observed result for the current status. A command from an old page is one of the choices.",
    },
    {
      code: [{ path: items, symbol: "transitionStockItem" }],
      rules: ["Moves", "Movable", "OwnVerdict"],
      title: "Give each command its verdict",
      values: [
        { name: "fact.requestRevision", value: "2" },
        { name: "fact.beforeRevision", value: "3" },
        { name: "fact.outcome", value: "stale" },
      ],
      what: "An operator reads a Missing tent at revision 2. Another operator saves the tent at revision 3. The old Check in command is stale. The tent stays Missing. A move of the Missing tent from a current page is also refused: only an item in the warehouse moves.",
    },
    {
      code: [
        { path: items, symbol: "transitionStockItem" },
        { path: items, symbol: "deleteStockItem" },
      ],
      rules: [
        "SafeCommand",
        "WrittenHistory",
        "UnchangedHistory",
        "KeptHistory",
        "Safety",
      ],
      title: "Change only what the command names",
      values: [
        { name: "fact.afterRows", value: "2" },
        { name: "fact.afterNewestFrom", value: "available" },
        { name: "fact.afterNewestTo", value: "checked_out" },
      ],
      what: "A written status event adds one to the revision and one row to the history. A written move changes the location and adds one row that names both locations. A refused command changes nothing. A delete of a retired item removes the item and its history.",
    },
  ],
  title: "Keep stock item commands safe",
};
/* jscpd:ignore-end */

/** The rules that the command models of the stock records share. */
/* jscpd:ignore-start -- static data, not code */
export const stockCommandRules: ModelGuide = {
  badOutcome:
    "A command for a missing row writes, an old page changes a newer row, a status moves outside the table of moves, or a delete removes a row that is not retired.",
  cast: [
    {
      meaning:
        "A stock item or a stock location. Each one has a status and a revision.",
      term: "record",
    },
    {
      meaning:
        "Each permitted move as source status, event, and target status.",
      term: "table of moves",
    },
    {
      meaning:
        "The result of one production command and the stored status and revision before and after it.",
      term: "fact",
    },
  ],
  claim:
    "This page explains the rules that the models of a stock item and of a stock location share. Each rule reads one fact.",
  limits: [
    "The helper has no state of its own, no start state, and no step relation.",
    "Each model that uses a rule supplies its own table of moves, its own facts, and its own safety claim.",
  ],
  module: "StockCommandRules",
  safety:
    "The helper does not claim safety by itself. It supplies the pieces that a model joins into its own safety rule.",
  steps: [
    {
      code: [],
      rules: ["SharedRefusal", "MovePermitted", "RevisionCommands"],
      title: "Refuse in the order of the checks",
      values: [
        { name: "fact.requestRevision", value: "2" },
        { name: "fact.beforeRevision", value: "3" },
        { name: "verdict", value: "stale" },
      ],
      what: "A missing row comes first, then an old revision, then a move that the table does not hold. A delete is refused until the row is Retired.",
    },
    {
      code: [],
      rules: [
        "VerdictOf",
        "WrittenRow",
        "KeptRow",
        "SafeRowCommand",
        "StartRow",
        "ApplyRow",
        "ApplyFlaggedRow",
      ],
      title: "Change the row only as the verdict says",
      values: [
        { name: "fact.beforeRevision", value: "3" },
        { name: "fact.afterRevision", value: "4" },
      ],
      what: "A written event, save, or move adds one to the revision. A written delete removes the row. A command that wrote nothing leaves the status and the revision as they were.",
    },
  ],
  title: "Share the rules of stock commands",
};
/* jscpd:ignore-end */
