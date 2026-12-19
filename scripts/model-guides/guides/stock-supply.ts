import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const writes = "src/shared/db/stock/holds.ts";
const rules = "src/shared/stock/holds.ts";

export const stockSupplyConservation: ModelGuide = {
  badOutcome:
    "Ada and Ben both get a hold on the same two cables. Or the hold removes the cables from stock.",
  cast: [
    { meaning: "One unit or one batch of identical units.", term: "item" },
    {
      meaning:
        "The number of units that the warehouse has, even if someone has a hold on them.",
      term: "on hand",
    },
    {
      meaning:
        "A promise of the whole item to one person. It ends on release or after the last day.",
      term: "live hold",
    },
  ],
  claim:
    "Only one person at a time can have a live hold on an item. The hold covers the whole item.",
  limits: [
    "The examples use an Available item. They cover one unit and batches of zero, two and one million units.",
    "Each write ends before the next starts. A separate API test sends two requests together. The model does not prove database locks or retries.",
    "The model tracks the person, not the request key or hold number. It does not cover allocations or transfers.",
  ],
  module: "StockSupplyConservation",
  safety:
    "Held units stay on hand. A second claim cannot displace a live hold. Release and expiry free the item without a change to the item itself.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock-supply.ts",
          symbol: "stockSupplyModel",
        },
        { path: rules, symbol: "canPlaceHold" },
      ],
      rules: ["Capacities", "People", "Init", "FactDomain"],
      title: "Start with an item on hand",
      values: [{ name: "onHand", value: "2" }],
      what: "The warehouse has two cables. No one has a hold yet. An empty batch cannot take a hold.",
    },
    {
      code: [{ path: writes, symbol: "createStockHold" }],
      rules: ["Verdict", "NextOwner", "Observe", "Next"],
      title: "Give the first person the whole batch",
      values: [
        { name: "owner", value: "Ada" },
        { name: "held", value: "2" },
      ],
      what: "Ada gets a hold. Ben asks for the same cables. His request fails. Ada keeps both cables on hold.",
    },
    {
      code: [
        { path: writes, symbol: "releaseStockHold" },
        { path: rules, symbol: "holdState" },
        { path: "src/shared/db/stock/hold-reads.ts", symbol: "liveHoldsQuery" },
      ],
      rules: ["Whole", "SafeCommand", "Safety"],
      title: "Free the item without a stock change",
      values: [
        { name: "held", value: "0" },
        { name: "onHand", value: "2" },
      ],
      what: "After release, Ben can get a hold. His hold still counts on the last day. The next day Cara can claim the cables. Both cables stay on hand throughout.",
    },
  ],
  title: "Keep held stock on hand",
};
/* jscpd:ignore-end */
