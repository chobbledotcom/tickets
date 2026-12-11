import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
export const stockLinkRules: ModelGuide = {
  badOutcome:
    "Two warehouse relationship models drift on retirement or tracking-mode rules, letting one model retire a linked item or narrow a multi-unit item.",
  cast: [
    {
      meaning:
        "The four lifecycle states shared across stock link models: bulk, unit, retired, and absent.",
      term: "item state",
    },
    {
      meaning:
        "An endpoint command that targets one stock item rather than a link pair: retire, setUnit, setBulk, or deleteItem.",
      term: "item command",
    },
  ],
  claim:
    "Every stock relationship model applies one shared item-side verdict and update rule while supplying its own link-side predicates and refusal words.",
  limits: [
    "This helper defines no state variables, initial state, transitions, or standalone safety invariant. Each calling model checks its own state space.",
    "Link-side rules such as cycles, packing, or listing deletion stay in each calling model.",
  ],
  module: "StockLinkRules",
  safety:
    "Any linked item refuses retirement, any multi-unit link blocks switching to unit mode, only a retired item can be deleted, and a write changes only the addressed item.",
  steps: [
    {
      code: [],
      rules: ["LinkItemStates", "LinkItemVerdict"],
      title: "Judge item-side commands from caller link predicates",
      what: "Each relationship model supplies whether the item has any link, whether it has a multi-unit link, and the refusal words to return. LinkItemVerdict checks absence, repeated retirement, active links, multi-unit links, and unretired deletion in production order.",
    },
    {
      code: [],
      rules: ["LinkWrittenItem"],
      title: "Update only the addressed item on a write",
      what: "LinkWrittenItem moves the target item to retired, absent, unit, or bulk while keeping every other item unchanged and never unretiring a retired item.",
    },
  ],
  title: "Shared item endpoint rules for warehouse link models",
};
/* jscpd:ignore-end */
