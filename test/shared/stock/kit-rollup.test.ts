import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { byId } from "#fp";
import {
  KitQuantityOverflow,
  kitQuantitiesExceedLimit,
  kitReadinessKindOf,
  kitRollupFor,
  safeKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import { stockKitLink, stockMeasureItem } from "#test-utils/stock-fixtures.ts";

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

    const readinessOf = kitReadinessKindOf({
      itemsById: items,
      links,
      reservedCountsAsReady: false,
    });
    const kinds = [...items.keys()].map((id) => readinessOf(id));
    const readsForAll = reads.parent;

    // One pass groups the links. The work does not grow with the items.
    expect(readsForAll).toBe(links.length);
    expect(kinds.filter((kind) => kind === "incomplete")).toHaveLength(
      kitCount,
    );
    expect(kinds.filter((kind) => kind === "no_accessories")).toHaveLength(
      items.size - kitCount,
    );
    const relaxedReadinessOf = kitReadinessKindOf({
      itemsById: items,
      links,
      reservedCountsAsReady: true,
    });
    for (const id of [1, 2, 7, 1000]) {
      expect(readinessOf(id)).toBe(
        kitRollupFor(id, items, links, false).readiness.kind,
      );
      expect(relaxedReadinessOf(id)).toBe(
        kitRollupFor(id, items, links, true).readiness.kind,
      );
    }
    expect(readinessOf(999_999)).toBe("no_accessories");

    const overflowReadiness = kitReadinessKindOf({
      itemsById: byId([
        stockMeasureItem(1),
        stockMeasureItem(2),
        stockMeasureItem(3),
        stockMeasureItem(4),
        stockMeasureItem(5),
      ]),
      links: [
        stockKitLink(1, 2, { quantityRequired: 9999 }),
        stockKitLink(2, 3, { quantityRequired: 9999 }),
        stockKitLink(3, 4, { quantityRequired: 9999 }),
        stockKitLink(4, 5, { quantityRequired: 9999 }),
      ],
      reservedCountsAsReady: false,
    });
    expect(overflowReadiness(1)).toBe("quantity_overflow");
  });

  it("rejects multiplicative chains and diamond DAGs that exceed MAX_KIT_TOTAL_QUANTITY", () => {
    const exactChain = [
      stockKitLink(1, 2, { quantityRequired: 1000 }),
      stockKitLink(2, 3, { quantityRequired: 1000 }),
    ];
    expect(kitQuantitiesExceedLimit(exactChain, 1)).toBe(false);

    const overflowChain = [
      stockKitLink(1, 2, { quantityRequired: 1000 }),
      stockKitLink(2, 3, { quantityRequired: 1001 }),
    ];
    expect(kitQuantitiesExceedLimit(overflowChain, 1)).toBe(true);
    expect(kitQuantitiesExceedLimit(overflowChain, 2)).toBe(true);

    const diamondOverflow = [
      stockKitLink(1, 2, { quantityRequired: 600 }),
      stockKitLink(1, 3, { quantityRequired: 600 }),
      stockKitLink(2, 4, { quantityRequired: 1000 }),
      stockKitLink(3, 4, { quantityRequired: 1000 }),
    ];
    expect(kitQuantitiesExceedLimit(diamondOverflow, 1)).toBe(true);

    expect(kitQuantitiesExceedLimit([], 1)).toBe(false);
    expect(safeKitQuantity(42, 7)).toBe(42);
    expect(() => safeKitQuantity(Number.MAX_SAFE_INTEGER + 1, 7)).toThrow(
      KitQuantityOverflow,
    );
  });
});
