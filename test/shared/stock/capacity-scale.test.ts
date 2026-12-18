/**
 * The work of the location capacity calculator must grow with the locations
 * and the items, not with one multiplied by the other.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  locationCapacities,
  type StockCapacityLocation,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import {
  stockCapacityLocation,
  stockKitLink,
  stockMeasureItem,
} from "#test/shared/stock/stock-measure-fixtures.ts";

const SITES = 10;
const BINS_PER_SITE = 9;
const ITEMS_PER_BIN = 3;

describe("location capacity at scale", () => {
  it("reads the tree and the place of each item one time, and adds each bin into its site", () => {
    const reads = { locationId: 0, parentId: 0 };
    const location = (id: number, parent: number | null) => ({
      ...stockCapacityLocation(id),
      get parentId() {
        // single-assignment-ignore: counts reads of the location's parent
        reads.parentId += 1;
        return parent;
      },
    });
    // Site s has the id s * 100. Its bins have the ids s * 100 + 1 to + 9.
    const siteIds = Array.from(
      { length: SITES },
      (_, site) => (site + 1) * 100,
    );
    const binIds = siteIds.flatMap((siteId) =>
      Array.from({ length: BINS_PER_SITE }, (_, bin) => siteId + bin + 1),
    );
    const locations: StockCapacityLocation[] = [
      ...siteIds.map((id) => location(id, null)),
      ...binIds.map((id) => location(id, id - (id % 100))),
    ];
    const items = binIds.flatMap((binId) =>
      Array.from({ length: ITEMS_PER_BIN }, (_, index) => {
        const item = stockMeasureItem(binId * 10 + index, { weightG: 1000 });
        return {
          ...item,
          get locationId() {
            // single-assignment-ignore: counts reads of the item's place
            reads.locationId += 1;
            return binId;
          },
        };
      }),
    );

    const capacities = locationCapacities(locations, items, []);

    expect(reads).toEqual({
      locationId: items.length,
      parentId: locations.length,
    });
    expect(
      siteIds.map((id) => [
        capacities.get(id)?.itemCount,
        capacities.get(id)?.weightG.used,
      ]),
    ).toEqual(
      siteIds.map(() => [
        BINS_PER_SITE * ITEMS_PER_BIN,
        BINS_PER_SITE * ITEMS_PER_BIN * 1000,
      ]),
    );
    expect(
      binIds.map((id) => [
        capacities.get(id)?.itemCount,
        capacities.get(id)?.weightG.used,
      ]),
    ).toEqual(binIds.map(() => [ITEMS_PER_BIN, ITEMS_PER_BIN * 1000]));
  });

  it("adds exact loose and packed space through six levels before it rounds", () => {
    const locations = [1, 2, 3, 4, 5, 6].map((id) =>
      stockCapacityLocation(id, {
        maxVolumeCm3: 1,
        maxWeightG: 5,
        parentId: id === 1 ? null : id - 1,
      }),
    );
    const small = { heightMm: 5, lengthMm: 5, weightG: 1, widthMm: 5 };
    const items = [5, 6].flatMap((locationId) => [
      stockMeasureItem(locationId, { ...small, locationId }),
      stockMeasureItem(locationId + 10, {
        ...small,
        locationId,
        quantity: 2,
        trackingMode: "bulk",
      }),
    ]);
    const links = [5, 6].map((id) =>
      stockKitLink(id, id + 10, { packedInsideParent: true }),
    );
    const caps = locationCapacities(locations, items, links);
    const root = caps.get(1);
    expect(root).toMatchObject({
      footprintCm2: { packedInside: 1, total: 1 },
      itemCount: 4,
      totalQuantity: 6,
      volumeCm3: { overloaded: false, packedInside: 1, remaining: 0, used: 1 },
      weightG: { overloaded: true, remaining: -1, used: 6 },
    });
    expect(caps.get(5)).toEqual(root);
    expect(caps.get(6)?.weightG.used).toBe(3);
    expect(summarizeStockCollection(items, links)).toMatchObject({
      footprintCm2: { packedInside: 1, total: 1 },
      volumeCm3: { packedInside: 1, total: 1 },
      weightG: { total: 6 },
    });
  });

  it("keeps the exact excess when the load exceeds the largest safe integer", () => {
    const max = Number.MAX_SAFE_INTEGER;
    const large = stockMeasureItem(1, {
      heightMm: 10,
      lengthMm: 10,
      quantity: max,
      trackingMode: "bulk",
      weightG: 2,
      widthMm: 10,
    });
    const extra = stockMeasureItem(2, {
      heightMm: 1,
      lengthMm: 1,
      weightG: 0,
      widthMm: 1,
    });
    const bin = stockCapacityLocation(1, { maxVolumeCm3: max, maxWeightG: 1 });
    const items = [large, extra];
    expect(locationCapacities([bin], items, []).get(1)).toMatchObject({
      footprintCm2: { total: max },
      totalQuantity: max,
      volumeCm3: { overloaded: true, percent: 100, remaining: -1, used: max },
      weightG: { percent: max, remaining: Number.MIN_SAFE_INTEGER, used: max },
    });
    const packed = stockKitLink(1, 2, {
      packedInsideParent: true,
      quantityRequired: 2,
    });
    const cargo = { ...large, id: 2, lengthMm: 20 };
    expect(summarizeStockCollection([large, cargo], [packed])).toMatchObject({
      footprintCm2: { packedInside: max, total: max },
      totalQuantity: max,
      volumeCm3: { packedInside: max, total: max },
      weightG: { total: max },
    });
  });

  it("counts zero measurements apart from unknown ones in the requested subtree", () => {
    const locations = [
      stockCapacityLocation(1),
      stockCapacityLocation(2, { parentId: 1 }),
      stockCapacityLocation(3),
    ];
    const zero = stockMeasureItem(1, { locationId: 2, weightG: 0, widthMm: 0 });
    const unknown = stockMeasureItem(2, { heightMm: null, weightG: null });
    const elsewhere = stockMeasureItem(3, { locationId: 3 });
    const caps = locationCapacities(
      locations,
      [zero, zero, unknown, elsewhere],
      [],
      new Set([1]),
    );
    expect([...caps.keys()]).toEqual([1]);
    const mixed = { measuredItems: 1, unmeasuredItems: 1, used: 0 };
    expect(caps.get(1)).toMatchObject({
      footprintCm2: { measuredItems: 2, total: 200, unmeasuredItems: 0 },
      itemCount: 2,
      volumeCm3: mixed,
      weightG: mixed,
    });
  });
});
