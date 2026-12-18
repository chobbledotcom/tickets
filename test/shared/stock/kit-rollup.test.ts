import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { byId } from "#fp";
import { kitReadinessKindOf, kitRollupFor } from "#shared/stock/kit-rollup.ts";
import {
  stockKitLink,
  stockMeasureItem,
} from "#test/shared/stock/stock-measure-fixtures.ts";

describe("stock kit rollup", () => {
  it("rolls up diamond DAG kits: sums the demand along every path, and counts reserved accessories under both settings", () => {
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
    const leftBagHoldsStand = stockKitLink(2, 4, { requiredInKit: true });
    const otherLinks = [
      stockKitLink(1, 2, { quantityRequired: 2, requiredInKit: true }),
      stockKitLink(1, 3, { requiredInKit: true }),
      stockKitLink(3, 4, { requiredInKit: true }),
      stockKitLink(2, 5, {
        packedInsideParent: true,
        quantityRequired: 2,
        requiredInKit: true,
      }),
      stockKitLink(3, 5, { quantityRequired: 3, requiredInKit: true }),
      stockKitLink(1, 6, { requiredInKit: false }),
    ];
    const links = [leftBagHoldsStand, ...otherLinks];

    const strictRollup = kitRollupFor(1, itemsById, links, false);
    expect(strictRollup.weightG).toEqual({
      measuredItems: 6,
      total: 21_110,
      unmeasuredItems: 0,
    });
    expect(strictRollup.volumeCm3).toEqual({
      measuredItems: 6,
      packedInside: 8000,
      total: 22_000,
      unmeasuredItems: 0,
    });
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
          availableQuantity: 1,
          itemId: 4,
          name: "Item 4",
          reason: "short_quantity",
          requiredQuantity: 3,
          sku: "SKU-4",
          status: "available",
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
      ready: 1,
      reservedCount: 1,
      total: 4,
    });

    const relaxedRollup = kitRollupFor(1, itemsById, links, true);
    expect(relaxedRollup.readiness.kind).toBe("incomplete");
    expect(relaxedRollup.readiness.blocking.map((b) => b.itemId)).toEqual([
      4, 5,
    ]);
    expect(relaxedRollup.readiness.reservedCount).toBe(1);

    const enoughXlr = new Map([...itemsById, [5, { ...xlr, quantity: 7 }]]);
    expect(kitRollupFor(1, enoughXlr, otherLinks, true).readiness).toEqual({
      blocking: [],
      kind: "complete",
      optionalCount: 1,
      ready: 4,
      reservedCount: 1,
      total: 4,
    });
  });

  it("accepts the last safe unit but detects overflow from a second path, even an optional one", () => {
    const limit = Number.MAX_SAFE_INTEGER;
    const items = byId([
      stockMeasureItem(1),
      stockMeasureItem(2),
      stockMeasureItem(3, { quantity: limit, trackingMode: "bulk" }),
    ]);
    const viaBag = [stockKitLink(1, 2), stockKitLink(2, 3)];
    const exact = [
      ...viaBag,
      stockKitLink(1, 3, { quantityRequired: limit - 1 }),
    ];
    expect(kitRollupFor(1, items, exact, false).readiness.kind).toBe(
      "complete",
    );
    expect(kitReadinessKindOf(items, exact, false)(1)).toBe("complete");
    for (const requiredInKit of [false, true]) {
      const links = [
        stockKitLink(1, 3, { quantityRequired: limit, requiredInKit }),
        ...viaBag,
      ];
      expect(kitRollupFor(1, items, links, false).readiness.kind).toBe(
        "quantity_overflow",
      );
      expect(kitReadinessKindOf(items, links, false)(1)).toBe(
        "quantity_overflow",
      );
    }
  });

  it("shows a kit as short when it needs an item that is tracked one by one more than once", () => {
    const root = stockMeasureItem(1, { weightG: 1000 });
    const trays = stockMeasureItem(2, {
      quantity: 3,
      trackingMode: "bulk",
      weightG: 100,
    });
    const meter = stockMeasureItem(3, { weightG: 50 });
    const links = [
      stockKitLink(1, 2, { quantityRequired: 3 }),
      stockKitLink(2, 3),
    ];
    const rollup = kitRollupFor(1, byId([root, trays, meter]), links, false);
    expect(rollup.readiness).toEqual({
      blocking: [
        {
          availableQuantity: 1,
          itemId: 3,
          name: "Item 3",
          reason: "short_quantity",
          requiredQuantity: 3,
          sku: "SKU-3",
          status: "available",
        },
      ],
      kind: "incomplete",
      optionalCount: 0,
      ready: 1,
      reservedCount: 0,
      total: 2,
    });
    expect(rollup.weightG.total).toBe(1000 + 300 + 150);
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
    expect(kitReadinessKindOf(byId([bag, cables]), links, false)(1)).toBe(
      "complete",
    );
    const full = rollup(2);
    expect(full.weightG.total).toBe(7000);
    expect(full.readiness).toEqual({
      blocking: [],
      kind: "complete",
      optionalCount: 1,
      ready: 1,
      reservedCount: 0,
      total: 1,
    });
    expect(rollup(1).readiness.blocking).toMatchObject([
      { availableQuantity: 1, itemId: 3, requiredQuantity: 2 },
    ]);
  });

  it("reports an item with no accessories as no kit", () => {
    const solo = stockMeasureItem(1, { weightG: 500 });
    const rollup = kitRollupFor(1, byId([solo]), [], false);
    expect(rollup.readiness).toEqual({
      blocking: [],
      kind: "no_accessories",
      optionalCount: 0,
      ready: 0,
      reservedCount: 0,
      total: 0,
    });
    expect(rollup.weightG.total).toBe(500);
  });

  it("gives an empty rollup for an item that was deleted before the read, even with links left over", () => {
    const others = byId([stockMeasureItem(1, { weightG: 500 })]);
    const empty = {
      footprintCm2: {
        measuredItems: 0,
        packedInside: 0,
        total: 0,
        unmeasuredItems: 0,
      },
      readiness: {
        blocking: [],
        kind: "no_accessories",
        optionalCount: 0,
        ready: 0,
        reservedCount: 0,
        total: 0,
      },
      volumeCm3: {
        measuredItems: 0,
        packedInside: 0,
        total: 0,
        unmeasuredItems: 0,
      },
      weightG: { measuredItems: 0, total: 0, unmeasuredItems: 0 },
    };
    expect(kitRollupFor(99, others, [], false)).toEqual(empty);
    expect(kitRollupFor(99, others, [stockKitLink(99, 1)], true)).toEqual(
      empty,
    );
  });

  it("throws on broken data and does not report the kit as ready", () => {
    const items = byId([
      stockMeasureItem(1),
      stockMeasureItem(2),
      stockMeasureItem(3),
    ]);
    const loopError = "The kit links of stock item 1 form a loop";
    expect(() =>
      kitRollupFor(1, items, [stockKitLink(1, 2), stockKitLink(2, 1)], false),
    ).toThrow(loopError);
    expect(() =>
      kitRollupFor(
        1,
        items,
        [stockKitLink(1, 2), stockKitLink(2, 3), stockKitLink(3, 2)],
        false,
      ),
    ).toThrow(loopError);

    const onlyRoot = byId([stockMeasureItem(1)]);
    expect(() =>
      kitRollupFor(1, onlyRoot, [stockKitLink(1, 2)], false),
    ).toThrow();
  });

  it("answers many kits from one grouping of the links, with the readiness that each single rollup gives", () => {
    // 40 kits of one parent and five accessories, and 200 items with no kit.
    const kitCount = 40;
    const parentIds = Array.from({ length: kitCount }, (_, kit) => kit * 6 + 1);
    const pairs = parentIds.flatMap((parentId) =>
      [1, 2, 3, 4, 5].map((offset) => [parentId, parentId + offset] as const),
    );
    const soloIds = Array.from({ length: 200 }, (_, index) => 1000 + index);
    const items = byId(
      [...parentIds, ...pairs.map(([, id]) => id), ...soloIds].map((id) =>
        stockMeasureItem(id, {
          status: id % 6 === 3 ? "reserved" : "available",
        }),
      ),
    );
    const reads = { parent: 0 };
    const links = pairs.map(([parentId, accessoryId]) => {
      const link = stockKitLink(parentId, accessoryId);
      return {
        ...link,
        get parentItemId() {
          // single-assignment-ignore: counts reads of the link's parent
          reads.parent += 1;
          return link.parentItemId;
        },
      };
    });

    const readiness = kitReadinessKindOf(items, links, false);
    const kinds = [...items.keys()].map(readiness);
    const readsForAll = reads.parent;

    // One pass groups the links. The work does not grow with the items.
    expect(readsForAll).toBe(links.length);
    expect(kinds.filter((kind) => kind === "incomplete")).toHaveLength(
      kitCount,
    );
    expect(kinds.filter((kind) => kind === "no_accessories")).toHaveLength(
      items.size - kitCount,
    );
    const relaxed = kitReadinessKindOf(items, links, true);
    for (const id of [1, 2, 7, 1000]) {
      expect(readiness(id)).toBe(
        kitRollupFor(id, items, links, false).readiness.kind,
      );
      expect(relaxed(id)).toBe(
        kitRollupFor(id, items, links, true).readiness.kind,
      );
    }
    expect(readiness(999_999)).toBe("no_accessories");
  });
});
