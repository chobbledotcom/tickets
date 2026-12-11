import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock-kit-links.ts";
const accessories = "src/shared/db/stock/accessories.ts";
const items = "src/shared/db/stock/items.ts";

export const stockKitLinks: ModelGuide = {
  badOutcome:
    "An accessory links back to its own ancestor and creates a cycle, or two parents both pack the same accessory inside themselves at once.",
  cast: [
    {
      meaning:
        "A warehouse item that can act as a parent kit, an accessory, or both. Bulk items can supply multiple units; unit items represent one.",
      term: "stock item",
    },
    {
      meaning:
        "One directed edge from a parent item to an accessory item. Its code records absence (0), loose quantity (1 or 2), or packed quantity (3 or 4).",
      term: "kit link",
    },
    {
      meaning:
        "Whether the accessory physically packs inside that parent. At most one parent may pack a given accessory at one time.",
      term: "packed inside",
    },
    {
      meaning:
        "The stored state of all three items (A, B, C) and all six directed edges at one point in time.",
      term: "graph",
    },
  ],
  claim:
    "For each observed command, the result must give the exact verdict and change only what that command permits, keeping the kit graph acyclic and single-packed.",
  limits: [
    "The observations cover selected commands on items A, B and C with quantities one and two and the packed flag. They do not cover larger graphs or all possible orders.",
    "Items start available. Snapshots track bulk, unit, retired and absent states, and do not track stale revisions, optional kit flags, physical locations or history rows.",
    "Each transaction finishes before the next starts. The model does not prove database locks, concurrent transaction races, HTTP responses or eventual progress.",
  ],
  module: "StockKitLinks",
  safety:
    "The kit graph has no cycles, packs each accessory inside at most one parent, keeps unit links at quantity one, keeps retired items unlinked, and leaves the graph unchanged on every refusal.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock-kit-observed.ts",
          symbol: "observeKitLinks",
        },
      ],
      rules: [
        "Ids",
        "Graph",
        "Before",
        "After",
        "CommandInScope",
        "FactDomain",
        "Init",
      ],
      title: "Start with three items and an empty kit graph",
      values: [
        { name: "itemA", value: "bulk" },
        { name: "itemB", value: "bulk" },
        { name: "itemC", value: "unit" },
      ],
      what: "Items A and B start as bulk items, C starts as a single unit, and all six directed edges start at zero. The producer runs real database writes and records the whole graph before and after each command.",
    },
    {
      code: [
        { path: accessories, symbol: "attachStockItemAccessory" },
        { path: accessories, symbol: "updateStockItemAccessory" },
        { path: accessories, symbol: "kitLinkOps" },
      ],
      rules: [
        "EdgeCode",
        "Qty",
        "Packed",
        "ItemOf",
        "EdgeOf",
        "HasEdge",
        "IsPacked",
        "Reaches",
        "Acyclic",
        "SinglePackedParent",
        "OptionVerdict",
        "AttachVerdict",
        "UpdateVerdict",
        "WrittenEdge",
      ],
      title: "Guard cycles, single packing, and edge updates",
      values: [
        { name: "chain", value: "A -> B -> C" },
        { name: "attach C -> A", value: "kit_cycle" },
        { name: "pack C in A while packed in B", value: "already_packed" },
      ],
      what: "Attaching refuses missing endpoints, self-loops, two-cycles, transitive three-cycles, duplicates, retired endpoints, multi-unit links on a unit item, and packing inside a second parent. Updating allows re-saving packed on the same parent, rejects packing while another parent packs it, and mutates only the addressed edge.",
    },
    {
      code: [
        { path: items, symbol: "stockItemWrites" },
        { path: items, symbol: "transitionStockItem" },
        { path: items, symbol: "deleteStockItem" },
      ],
      rules: ["ItemVerdict", "Verdict", "ValidKit"],
      title: "Guard item tracking mode, retirement, and deletion",
      values: [
        {
          name: "setUnit on B with A -> B qty 2",
          value: "accessory_quantity_unit",
        },
        { name: "retire A or C while linked", value: "has_kit_links" },
      ],
      what: "Any incoming link needing more than one unit blocks switching an accessory to unit mode. Any incident kit link as parent or accessory blocks retirement. Only a retired item can be deleted.",
    },
    {
      code: [{ path: producer, symbol: "stockKitModel" }],
      rules: ["Expected", "ApplyCommand", "Next"],
      title: "Compare the full graph after every command",
      what: "A step may pick any observation whose whole before graph matches Current. The model derives the expected verdict and every item and edge from Current and the command, checking both against the observed outcome and after graph.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/stock-link-model.ts",
          symbol: "linkTrailModel",
        },
      ],
      rules: ["KitGraphs", "Safety"],
      title: "Check the start and five negative controls",
      what: "The checker verifies the initial graph and one step from any safe graph. Five controls must fail with a counterexample: accepting a transitive three-cycle, packing an accessory inside two parents, updating the wrong edge, retiring a linked item, and starting from a cyclic graph.",
    },
  ],
  title: "Keep warehouse kit links acyclic and single-packed",
};
/* jscpd:ignore-end */
