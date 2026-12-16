// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { writeOutcome } from "#scripts/verify-models/stock-fixtures.ts";
import { errorResult } from "#shared/result.ts";
import { describeLinkEvidence } from "./stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const outcomes = {
  attach: [
    "accessory_already_attached",
    "accessory_missing",
    "accessory_quantity_unit",
    "accessory_retired",
    "already_packed",
    "kit_cycle",
    "notFound",
    "parent_retired",
    "written",
  ],
  deleteItem: ["notFound", "not_retired", "written"],
  detach: ["notFound", "written"],
  retire: ["has_kit_links", "notFound", "refused", "written"],
  setBulk: ["notFound", "written"],
  setUnit: ["accessory_quantity_unit", "notFound", "written"],
  update: ["accessory_quantity_unit", "already_packed", "notFound", "written"],
};

const controls = [
  [
    {
      accessory: 1,
      action: "attach",
      beforeAB: 4,
      beforeBC: 3,
      outcome: "kit_cycle",
      packed: false,
      parent: 3,
      quantity: 1,
    },
    { afterCA: 1, outcome: "written" },
  ],
  [
    {
      accessory: 3,
      action: "attach",
      beforeAB: 4,
      beforeBC: 3,
      outcome: "already_packed",
      packed: true,
      parent: 1,
      quantity: 1,
    },
    { afterAC: 3, outcome: "written" },
  ],
  [
    {
      accessory: 3,
      action: "update",
      afterAC: 2,
      afterBC: 1,
      beforeAC: 3,
      beforeBC: 1,
      beforeC: "bulk",
      outcome: "written",
      packed: false,
      parent: 1,
      quantity: 2,
    },
    { afterAC: 3, afterBC: 2 },
  ],
  [
    {
      action: "retire",
      afterA: "bulk",
      beforeA: "bulk",
      beforeAB: 3,
      beforeAC: 2,
      outcome: "has_kit_links",
      parent: 1,
    },
    { afterA: "retired", outcome: "written" },
  ],
  [
    {
      accessory: 1,
      action: "attach",
      beforeAB: 0,
      beforeBA: 0,
      outcome: "kit_cycle",
      parent: 1,
    },
    { beforeAB: 1, beforeBA: 1 },
  ],
] as const;

const examples = [
  { accessory: 1, action: "attach", outcome: "kit_cycle", parent: 1 },
  {
    accessory: 1,
    action: "attach",
    beforeAB: 4,
    outcome: "kit_cycle",
    parent: 2,
  },
  {
    accessory: 1,
    action: "attach",
    beforeAB: 4,
    beforeBC: 3,
    outcome: "kit_cycle",
    parent: 3,
  },
  {
    accessory: 3,
    action: "attach",
    afterAC: 1,
    beforeAB: 4,
    beforeBC: 3,
    outcome: "written",
    packed: false,
    parent: 1,
  },
  {
    accessory: 3,
    action: "update",
    beforeAC: 1,
    beforeBC: 3,
    outcome: "already_packed",
    packed: true,
    parent: 1,
  },
  {
    accessory: 3,
    action: "update",
    afterBC: 3,
    beforeBC: 3,
    outcome: "written",
    packed: true,
    parent: 2,
  },
  {
    accessory: 3,
    action: "update",
    afterAC: 3,
    beforeAC: 1,
    beforeBC: 1,
    outcome: "written",
    packed: true,
    parent: 1,
  },
  {
    action: "setUnit",
    beforeAB: 4,
    beforeB: "bulk",
    outcome: "accessory_quantity_unit",
    parent: 2,
  },
  {
    action: "retire",
    beforeAC: 2,
    beforeBC: 1,
    outcome: "has_kit_links",
    parent: 3,
  },
];
/* jscpd:ignore-end */

describeLinkEvidence("stock kit link", {
  controls,
  examples,
  factSet: "KitFacts",
  initial: ["bulk", "bulk", "unit", 0, 0, 0, 0, 0, 0],
  keys: ["A", "B", "C", "AB", "AC", "BA", "BC", "CA", "CB"],
  module: "StockKitLinks",
  outcomes,
});

it("renders structured catalog impact refusals as impact_confirmation_required", () => {
  expect(
    writeOutcome(
      errorResult({
        impact: {
          affected: [],
          fingerprint: "fp",
        },
      }),
    ),
  ).toBe("impact_confirmation_required");
});
