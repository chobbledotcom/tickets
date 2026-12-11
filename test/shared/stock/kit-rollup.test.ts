import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { byId } from "#fp";
import { kitRollupFor } from "#shared/stock/kit-rollup.ts";
import {
  stockKitLink,
  stockMeasureItem,
} from "#test/shared/stock/stock-measure-fixtures.ts";

describe("stock kit rollup", () => {
  it("rolls up diamond DAG kits: sums bulk requirements, counts unit accessories once, and applies reserved readiness setting", () => {
    const speaker = stockMeasureItem(1, { weightG: 10_000 });
    const leftBag = stockMeasureItem(2, {
      quantity: 2,
      trackingMode: "bulk",
      weightG: 500,
    });
    const rightBag = stockMeasureItem(3, { status: "reserved", weightG: 400 });
    const sharedStand = stockMeasureItem(4, { weightG: 3000 });
    const xlr = stockMeasureItem(5, {
      quantity: 5,
      trackingMode: "bulk",
      weightG: 100,
    });
    const spareSticker = stockMeasureItem(6, {
      status: "missing",
      weightG: 10,
    });
    const itemsById = byId([
      speaker,
      leftBag,
      rightBag,
      sharedStand,
      xlr,
      spareSticker,
    ]);
    const links = [
      stockKitLink(1, 2, { quantityRequired: 2, requiredInKit: true }),
      stockKitLink(1, 3, { requiredInKit: true }),
      stockKitLink(2, 4, { requiredInKit: true }),
      stockKitLink(3, 4, { requiredInKit: true }),
      stockKitLink(2, 5, {
        packedInsideParent: true,
        quantityRequired: 2,
        requiredInKit: true,
      }),
      stockKitLink(3, 5, { quantityRequired: 3, requiredInKit: true }),
      stockKitLink(1, 6, { requiredInKit: false }),
    ];

    const strictRollup = kitRollupFor(1, itemsById, links, false);
    expect(strictRollup.weightG).toEqual({
      measuredItems: 6,
      total: 15_110,
      unmeasuredItems: 0,
    });
    expect(strictRollup.volumeCm3.total).toBe(18_000);
    expect(strictRollup.readiness).toEqual({
      blocking: [
        {
          availableQuantity: 1,
          itemId: 3,
          name: "Item 3",
          reason: "status",
          requiredQuantity: 1,
          sku: "SKU-3",
          status: "reserved",
        },
        {
          availableQuantity: 5,
          itemId: 5,
          name: "Item 5",
          reason: "short_quantity",
          requiredQuantity: 7,
          sku: "SKU-5",
          status: "available",
        },
      ],
      kind: "incomplete",
      optionalCount: 1,
      ready: 2,
      total: 4,
    });

    const relaxedRollup = kitRollupFor(1, itemsById, links, true);
    expect(relaxedRollup.readiness.kind).toBe("incomplete");
    expect(relaxedRollup.readiness.blocking.map((b) => b.itemId)).toEqual([5]);

    const enoughXlr = new Map([...itemsById, [5, { ...xlr, quantity: 7 }]]);
    expect(kitRollupFor(1, enoughXlr, links, true).readiness).toEqual({
      blocking: [],
      kind: "complete",
      optionalCount: 1,
      ready: 4,
      total: 4,
    });
  });

  it("counts optional paths in kit weight but not in required quantities", () => {
    const root = stockMeasureItem(1);
    const bag = stockMeasureItem(2);
    const cables = stockMeasureItem(3, { quantity: 2, trackingMode: "bulk" });
    const links = [
      stockKitLink(1, 2, { requiredInKit: false }),
      stockKitLink(1, 3, { quantityRequired: 2 }),
      stockKitLink(2, 3, { quantityRequired: 3 }),
    ];
    const rollup = (quantity: number) =>
      kitRollupFor(1, byId([root, bag, { ...cables, quantity }]), links, false);
    const full = rollup(2);
    expect(full.weightG.total).toBe(7000);
    expect(full.readiness).toEqual({
      blocking: [],
      kind: "complete",
      optionalCount: 1,
      ready: 1,
      total: 1,
    });
    expect(rollup(1).readiness.blocking).toMatchObject([
      { availableQuantity: 1, itemId: 3, requiredQuantity: 2 },
    ]);
  });

  it("handles items with no accessories, missing target ids, and corrupted kit cycles", () => {
    const solo = stockMeasureItem(1, { weightG: 500 });
    expect(kitRollupFor(1, byId([solo]), [], false).readiness).toEqual({
      blocking: [],
      kind: "no_accessories",
      optionalCount: 0,
      ready: 0,
      total: 0,
    });
    expect(kitRollupFor(99, byId([solo]), [], false).weightG.total).toBe(0);

    const brokenLinks = [stockKitLink(1, 2), stockKitLink(2, 1)];
    expect(kitRollupFor(1, byId([solo]), brokenLinks, false).readiness).toEqual(
      {
        blocking: [],
        kind: "no_accessories",
        optionalCount: 0,
        ready: 0,
        total: 0,
      },
    );
    const downstreamCycle = [
      stockKitLink(1, 2),
      stockKitLink(2, 3),
      stockKitLink(3, 2),
    ];
    expect(
      kitRollupFor(
        1,
        byId([solo, stockMeasureItem(2), stockMeasureItem(3)]),
        downstreamCycle,
        false,
      ).readiness,
    ).toEqual({
      blocking: [],
      kind: "complete",
      optionalCount: 0,
      ready: 1,
      total: 1,
    });
  });
});
