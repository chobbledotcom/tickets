// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  linkDeleteResult,
  linkItemState,
} from "#scripts/verify-models/stock-listing-facts.ts";
import { observeLinks } from "#scripts/verify-models/stock-listing-observed.ts";
import { expectStockChanges } from "./stock-command-evidence.ts";

const initial = {
  A: "bulk",
  AX: 0,
  AY: 0,
  aRevision: 1,
  B: "unit",
  BX: 0,
  BY: 0,
  bRevision: 1,
  count: 0,
  X: true,
  Y: true,
} as const;

it("changes only the selected item and listing pair and protects both ends until the last detach", async () => {
  await expectStockChanges(observeLinks, initial, [
    [["attach", 1, 1, 1], "written", { AX: 1, count: 1 }],
    [["deleteListing", 0, 1, 0], "has_stock"],
    [["attach", 1, 2, 1], "written", { AY: 1, count: 2 }],
    [["attach", 2, 1, 2], "listing_quantity_unit"],
    [["update", 2, 1, 1], "notFound"],
    [["detach", 2, 1, 0], "notFound"],
    [["attach", 2, 1, 1], "written", { BX: 1, count: 3 }],
    [["attach", 2, 2, 1], "written", { BY: 1, count: 4 }],
    [["attach", 2, 1, 2], "listing_already_attached"],
    [["update", 2, 1, 2], "listing_quantity_unit"],
    [["update", 1, 2, 2], "written", { AY: 2 }],
    [["deleteListing", 0, 2, 0], "has_stock"],
    [["setUnit", 1, 0, 0], "listing_quantity_unit"],
    [["deleteItem", 1, 0, 0], "not_retired"],
    [["detach", 1, 1, 0], "written", { AX: 0, count: 3 }],
    [["deleteListing", 0, 1, 0], "has_stock"],
    [["retire", 1, 0, 0], "has_listing_links"],
    [["detach", 2, 1, 0], "written", { BX: 0, count: 2 }],
    [["deleteListing", 0, 1, 0], "written", { X: false }],
    [["attach", 2, 1, 1], "listing_missing"],
    [["update", 2, 1, 1], "notFound"],
    [["detach", 2, 1, 0], "notFound"],
    [["update", 1, 2, 1], "written", { AY: 1 }],
    [["setBulk", 2, 0, 0], "written", { B: "bulk", bRevision: 2 }],
    [["update", 2, 2, 2], "written", { BY: 2 }],
    [["setUnit", 1, 0, 0], "written", { A: "unit", aRevision: 2 }],
    [["detach", 1, 2, 0], "written", { AY: 0, count: 1 }],
    [["retire", 1, 0, 0], "written", { A: "retired", aRevision: 3 }],
    [["retire", 1, 0, 0], "refused"],
    [["attach", 1, 2, 1], "item_retired"],
    [["deleteItem", 1, 0, 0], "written", { A: "absent", aRevision: 0 }],
    [["attach", 1, 2, 1], "notFound"],
    [["update", 1, 2, 1], "notFound"],
    [["detach", 1, 2, 0], "notFound"],
    [["setUnit", 1, 0, 0], "notFound"],
    [["setBulk", 1, 0, 0], "notFound"],
    [["retire", 1, 0, 0], "notFound"],
    [["deleteItem", 1, 0, 0], "notFound"],
    [["detach", 2, 2, 0], "written", { BY: 0, count: 0 }],
    [["deleteListing", 0, 2, 0], "written", { Y: false }],
    [["attach", 1, 2, 1], "notFound"],
  ]);
});

it("keeps X on the first item after the second detaches and Y goes", async () => {
  await expectStockChanges(observeLinks, initial, [
    [["attach", 2, 1, 1], "written", { BX: 1, count: 1 }],
    [["attach", 1, 2, 1], "written", { AY: 1, count: 2 }],
    [["attach", 1, 1, 1], "written", { AX: 1, count: 3 }],
    [["update", 1, 1, 2], "written", { AX: 2 }],
    [["detach", 2, 1, 0], "written", { BX: 0, count: 2 }],
    [["deleteListing", 0, 1, 0], "has_stock"],
    [["detach", 1, 2, 0], "written", { AY: 0, count: 1 }],
    [["deleteListing", 0, 2, 0], "written", { Y: false }],
    [["setUnit", 1, 0, 0], "listing_quantity_unit"],
    [["retire", 2, 0, 0], "written", { B: "retired", bRevision: 2 }],
    [["setBulk", 2, 0, 0], "written", { bRevision: 3 }],
    [["attach", 2, 1, 1], "item_retired"],
  ]);
});

it("rejects a reserved item instead of counting it as an available unit", () => {
  expect(() =>
    linkItemState({ status: "reserved", trackingMode: "unit" }),
  ).toThrow("Unexpected stock item status: reserved");
});

it("does not credit the stock guard for a live subscription refusal", () => {
  const refusal =
    "This order has a subscription that still charges. Cancel the subscription first.";
  expect(() => linkDeleteResult(refusal)).toThrow(
    `Unexpected listing delete refusal: ${refusal}`,
  );
});
