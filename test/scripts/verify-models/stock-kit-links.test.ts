// test-groups: run-alone
import { it } from "@std/testing/bdd";
import { observeKitLinks } from "#scripts/verify-models/stock-kit-observed.ts";
import { expectStockChanges } from "./stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const empty = {
  A: "bulk",
  AB: null,
  AC: null,
  aRevision: 1,
  B: "bulk",
  BA: null,
  BC: null,
  bRevision: 1,
  C: "unit",
  CA: null,
  CB: null,
  count: 0,
  cRevision: 1,
} as const;
const packed = { packed: true, quantity: 1, required: true };
const pair = { packed: true, quantity: 2, required: true };
const loose = { packed: false, quantity: 1, required: true };
const two = { packed: false, quantity: 2, required: true };
/* jscpd:ignore-end */

it("refuses cycles of one to three items and keeps the exact quantity and packed parent", async () => {
  await expectStockChanges(observeKitLinks, empty, [
    [["attach", 1, 1, 1, false], "kit_cycle"],
    [["attach", 1, 2, 2, true], "written", { AB: pair, count: 1 }],
    [["attach", 2, 1, 1, false], "kit_cycle"],
    [["attach", 1, 2, 1, false], "accessory_already_attached"],
    [["attach", 2, 3, 2, false], "accessory_quantity_unit"],
    [["attach", 2, 3, 1, true], "written", { BC: packed, count: 2 }],
    [["attach", 3, 1, 1, false], "kit_cycle"],
    [["attach", 1, 3, 1, true], "already_packed"],
    [["attach", 1, 3, 1, false], "written", { AC: loose, count: 3 }],
    [["update", 1, 3, 1, true], "already_packed"],
    [["update", 2, 3, 1, true], "written"],
    [["update", 2, 3, 2, false], "accessory_quantity_unit"],
    [["update", 2, 3, 1, false], "written", { BC: loose }],
    [["update", 1, 3, 1, true], "written", { AC: packed }],
    [["setUnit", 2, 0, 0, false], "accessory_quantity_unit"],
    [["setBulk", 3, 0, 0, false], "written", { C: "bulk", cRevision: 2 }],
    [["update", 1, 3, 2, false], "written", { AC: two }],
    [["update", 1, 2, 1, true], "written", { AB: packed }],
    [["setUnit", 2, 0, 0, false], "written", { B: "unit", bRevision: 2 }],
    [["retire", 1, 0, 0, false], "has_kit_links"],
    [["retire", 3, 0, 0, false], "has_kit_links"],
    [["deleteItem", 1, 0, 0, false], "not_retired"],
    [["detach", 1, 2, 0, false], "written", { AB: null, count: 2 }],
    [["detach", 1, 2, 0, false], "notFound"],
    [["update", 1, 2, 1, false], "notFound"],
    [["detach", 1, 3, 0, false], "written", { AC: null, count: 1 }],
    [["retire", 1, 0, 0, false], "written", { A: "retired", aRevision: 2 }],
    [["retire", 1, 0, 0, false], "refused"],
    [["attach", 1, 2, 1, false], "parent_retired"],
    [["attach", 2, 1, 1, false], "accessory_retired"],
    [["deleteItem", 1, 0, 0, false], "written", { A: "absent", aRevision: 0 }],
    [["attach", 1, 2, 1, false], "notFound"],
    [["attach", 2, 1, 1, false], "accessory_missing"],
    [["retire", 1, 0, 0, false], "notFound"],
    [["setUnit", 1, 0, 0, false], "notFound"],
    [["setBulk", 1, 0, 0, false], "notFound"],
    [["deleteItem", 1, 0, 0, false], "notFound"],
    [["detach", 2, 3, 0, false], "written", { BC: null, count: 0 }],
    [["setUnit", 3, 0, 0, false], "written", { C: "unit", cRevision: 3 }],
  ]);
});

it("lets either parent pack the accessory first but never both", async () => {
  await expectStockChanges(observeKitLinks, empty, [
    [["attach", 1, 3, 1, true], "written", { AC: packed, count: 1 }],
    [["attach", 2, 3, 1, true], "already_packed"],
    [["attach", 2, 3, 1, false], "written", { BC: loose, count: 2 }],
    [["update", 2, 3, 1, true], "already_packed"],
    [["update", 2, 3, 2, true], "accessory_quantity_unit"],
    [["detach", 1, 3, 0, false], "written", { AC: null, count: 1 }],
    [["update", 2, 3, 1, true], "written", { BC: packed }],
    [["attach", 1, 3, 1, false], "written", { AC: loose, count: 2 }],
    [["setBulk", 3, 0, 0, false], "written", { C: "bulk", cRevision: 2 }],
    [["update", 2, 3, 2, false], "written", { BC: two }],
    [["setUnit", 3, 0, 0, false], "accessory_quantity_unit"],
    [["detach", 1, 3, 0, false], "written", { AC: null, count: 1 }],
    [["attach", 3, 1, 1, false], "written", { CA: loose, count: 2 }],
    [["attach", 1, 2, 1, false], "kit_cycle"],
  ]);
});
