// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { once } from "#fp";
import {
  linkDeleteResult,
  linkItemState,
} from "#scripts/verify-models/stock-listing-facts.ts";
import { requireValue } from "#shared/required-value.ts";
import { records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";
import { type CommandFact, holds } from "./stock-command-evidence.ts";

const model = registeredModel("StockListingLinks");
const clean = once(async () => records(await model.data(), "LinkFacts"));

const state = (fact: CommandFact, side: "before" | "after") =>
  ["A", "B", "X", "Y", "AX", "AY", "BX", "BY"].map(
    (key) => fact[`${side}${key}`],
  );

/* jscpd:ignore-start -- static data, not code */
const outcomes = {
  attach: [
    "item_retired",
    "listing_already_attached",
    "listing_missing",
    "listing_quantity_unit",
    "notFound",
    "written",
  ],
  deleteItem: ["notFound", "not_retired", "written"],
  deleteListing: ["has_stock", "written"],
  detach: ["notFound", "written"],
  retire: ["has_listing_links", "notFound", "refused", "written"],
  setBulk: ["notFound", "written"],
  setUnit: ["listing_quantity_unit", "notFound", "written"],
  update: ["listing_quantity_unit", "notFound", "written"],
};

const fullGraph = { beforeAX: 1, beforeAY: 1, beforeBX: 1, beforeBY: 1 };
const unequal = { ...fullGraph, beforeAY: 2 };
const controls = [
  [
    {
      ...fullGraph,
      action: "update",
      afterAX: 1,
      afterAY: 2,
      beforeA: "bulk",
      item: 1,
      listing: 2,
      outcome: "written",
      quantity: 2,
    },
    { afterAX: 2, afterAY: 1 },
  ],
  [
    {
      ...unequal,
      action: "detach",
      afterAX: 0,
      afterAY: 2,
      afterBX: 1,
      afterBY: 1,
      item: 1,
      listing: 1,
      outcome: "written",
    },
    { afterBX: 0 },
  ],
  [
    {
      ...unequal,
      action: "retire",
      afterA: "bulk",
      beforeAX: 0,
      item: 1,
      outcome: "has_listing_links",
    },
    { afterA: "retired", outcome: "written" },
  ],
  [
    {
      action: "attach",
      beforeAX: 0,
      item: 1,
      listing: 1,
      outcome: "written",
      quantity: 1,
    },
    { beforeAX: 3 },
  ],
] as const;

const blockedDeleteX = {
  action: "deleteListing",
  listing: 1,
  outcome: "has_stock",
};
const examples = [
  { ...blockedDeleteX, beforeAX: 1, beforeBX: 0 },
  { ...blockedDeleteX, beforeAX: 0, beforeBX: 1 },
  { ...unequal, action: "deleteListing", listing: 2, outcome: "has_stock" },
  {
    ...unequal,
    action: "setUnit",
    beforeA: "bulk",
    item: 1,
    outcome: "listing_quantity_unit",
  },
  {
    action: "setUnit",
    afterA: "unit",
    afterAY: 1,
    afterBY: 2,
    beforeA: "bulk",
    beforeAY: 1,
    item: 1,
    outcome: "written",
  },
  {
    action: "setBulk",
    afterB: "bulk",
    afterBY: 1,
    beforeB: "unit",
    item: 2,
    outcome: "written",
  },
  {
    action: "deleteListing",
    afterAY: 2,
    afterBY: 1,
    afterX: false,
    beforeX: true,
    listing: 1,
    outcome: "written",
  },
  {
    action: "attach",
    beforeB: "unit",
    beforeBX: 1,
    item: 2,
    listing: 1,
    outcome: "listing_already_attached",
    quantity: 2,
  },
  {
    action: "attach",
    beforeB: "unit",
    beforeX: false,
    item: 2,
    listing: 1,
    outcome: "listing_missing",
  },
  {
    action: "update",
    beforeX: false,
    item: 2,
    listing: 1,
    outcome: "notFound",
  },
  {
    action: "detach",
    beforeX: false,
    item: 2,
    listing: 1,
    outcome: "notFound",
  },
  {
    action: "retire",
    afterA: "retired",
    afterBY: 2,
    beforeA: "unit",
    item: 1,
    outcome: "written",
  },
  {
    action: "deleteItem",
    afterA: "absent",
    afterBY: 2,
    beforeA: "retired",
    item: 1,
    outcome: "written",
  },
  {
    action: "attach",
    beforeA: "retired",
    beforeY: true,
    item: 1,
    listing: 2,
    outcome: "item_retired",
  },
  {
    action: "attach",
    beforeA: "absent",
    beforeY: true,
    item: 1,
    listing: 2,
    outcome: "notFound",
  },
  {
    action: "update",
    beforeA: "absent",
    item: 1,
    listing: 2,
    outcome: "notFound",
  },
  {
    action: "detach",
    beforeA: "absent",
    item: 1,
    listing: 2,
    outcome: "notFound",
  },
  {
    action: "attach",
    beforeA: "absent",
    beforeY: false,
    item: 1,
    listing: 2,
    outcome: "notFound",
  },
];
/* jscpd:ignore-end */

describe("stock listing link evidence", () => {
  it("rejects a reserved item instead of treating it as an available unit", () => {
    expect(() =>
      linkItemState({ status: "reserved", trackingMode: "unit" }),
    ).toThrow("Unexpected item status in the link model: reserved");
  });

  it("does not credit the stock guard for a live subscription refusal", () => {
    const refusal =
      "This order has a subscription that still charges. Cancel the subscription first.";
    expect(() => linkDeleteResult(refusal)).toThrow(
      `Unexpected listing delete refusal: ${refusal}`,
    );
  });

  it("connects every sampled command to the stated initial graph", async () => {
    const facts = await clean();
    expect(facts.map((fact) => state(fact, "before"))).toEqual([
      ["bulk", "unit", true, true, 0, 0, 0, 0],
      ...facts.slice(0, -1).map((fact) => state(fact, "after")),
    ]);
  });

  it("exercises each verdict and keeps the whole graph on each refusal", async () => {
    const facts = await clean();
    const observed = new Set(facts.map((f) => `${f.action}:${f.outcome}`));
    const expected = Object.entries(outcomes).flatMap(([action, values]) =>
      values.map((value) => `${action}:${value}`),
    );
    expect(observed).toEqual(new Set(expected));
    const refused = facts.filter((f) => f.outcome !== "written");
    expect(refused.map((f) => state(f, "after"))).toEqual(
      refused.map((f) => state(f, "before")),
    );
    expect(facts).toEqual(
      expect.arrayContaining(
        examples.map((row) => expect.objectContaining(row)),
      ),
    );
  });

  it("changes only the named victim and keeps its shared neighbours observable", async () => {
    const facts = await clean();
    expect(model.controls).toHaveLength(controls.length);
    for (const [index, [sample, change]] of controls.entries()) {
      const control = requireValue(
        model.controls[index],
        "Missing link control",
      );
      const victim = requireValue(
        facts.find((f) => holds(f, sample)),
        `Missing clean victim of ${control.name}`,
      );
      const changed = records(await control.data(), "LinkFacts");
      expect(changed).toEqual(
        facts.map((fact) => (fact === victim ? { ...fact, ...change } : fact)),
      );
    }
  });
});
