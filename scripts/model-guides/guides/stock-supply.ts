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
        "A promise of a quantity to one person. It ends on release or after the last day.",
      term: "live hold",
    },
  ],
  claim:
    "Each hold gets the exact quantity that the person requested. Together the holds cannot exceed stock on hand.",
  limits: [
    "The examples use an Available item. They cover one unit and batches of zero, two, five and one million units.",
    "Each write ends before the next starts. A separate API test sends two requests together. The model does not prove database locks or retries.",
    "The model tracks the person, not the request key or hold number. It does not cover allocations or transfers.",
  ],
  module: "StockSupplyConservation",
  safety:
    "Held units stay on hand. Release or expiry frees only the units in that hold.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock/supply.ts",
          symbol: "stockSupplyModel",
        },
        { path: rules, symbol: "freeStockQuantity" },
      ],
      rules: ["Capacities", "People", "Init", "FactDomain"],
      title: "Start with an item on hand",
      values: [{ name: "onHand", value: "5" }],
      what: "The warehouse has five cables. No one has a hold yet. An empty batch cannot take a hold.",
    },
    {
      code: [{ path: writes, symbol: "createStockHold" }],
      rules: ["Verdict", "NextOwner", "Observe", "Next"],
      title: "Share a batch between two people",
      values: [
        { name: "owner", value: "Ada,Ben" },
        { name: "held", value: "3" },
      ],
      what: "Ada holds two cables. Ben holds one. Cara asks for three more. The warehouse has only two free, so her request fails.",
    },
    {
      code: [
        { path: writes, symbol: "releaseStockHold" },
        { path: rules, symbol: "holdState" },
        { path: "src/shared/db/stock/hold-reads.ts", symbol: "liveHoldsQuery" },
      ],
      rules: ["Supply", "HoldCount", "SafeCommand", "Safety"],
      title: "Free only the units on one hold",
      values: [
        { name: "held", value: "1" },
        { name: "onHand", value: "5" },
      ],
      what: "Ada releases two cables. Ben still has one on hold through its last day. The next day all five are free.",
    },
  ],
  title: "Keep held stock on hand",
};
/* jscpd:ignore-end */
