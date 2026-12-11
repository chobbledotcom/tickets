import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  locationCapacities,
  type StockCapacityLocation,
  summarizeStockCollection,
  unitFootprintCm2OrNull,
  unitVolumeCm3OrNull,
} from "#shared/stock/calculators.ts";
import { formatAreaCm2 } from "#shared/stock/format.ts";
import { locationSubtreeIds } from "#shared/stock/hierarchy.ts";
import {
  isStockItemOnHand,
  isStockItemReadyForKit,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  stockKitLink,
  stockMeasureItem,
} from "#test/shared/stock/stock-measure-fixtures.ts";

const loc = (
  id: number,
  overrides: Partial<StockCapacityLocation> = {},
): StockCapacityLocation => ({
  id,
  innerHeightMm: null,
  innerLengthMm: null,
  innerWidthMm: null,
  maxVolumeCm3: null,
  maxWeightG: null,
  parentId: null,
  ...overrides,
});

describe("stock calculators", () => {
  it("formats areas in cm² and m² and computes ceiling geometry", () => {
    expect(formatAreaCm2(250)).toBe("250 cm²");
    expect(formatAreaCm2(15_000)).toBe("1.5 m²");
    expect(
      unitVolumeCm3OrNull({ heightMm: 11, lengthMm: 11, widthMm: 11 }),
    ).toBe(2);
    expect(
      unitVolumeCm3OrNull({ heightMm: null, lengthMm: 100, widthMm: 100 }),
    ).toBeNull();
    expect(
      unitVolumeCm3OrNull({ heightMm: 100, lengthMm: null, widthMm: 100 }),
    ).toBeNull();
    expect(
      unitVolumeCm3OrNull({ heightMm: 100, lengthMm: 100, widthMm: null }),
    ).toBeNull();
    expect(unitFootprintCm2OrNull({ lengthMm: 11, widthMm: 11 })).toBe(2);
    expect(unitFootprintCm2OrNull({ lengthMm: null, widthMm: 100 })).toBeNull();
    expect(unitFootprintCm2OrNull({ lengthMm: 100, widthMm: null })).toBeNull();
  });

  it("derives on-hand and kit-ready status predicates from the item machine", () => {
    const onHand: StockItemStatus[] = [
      "available",
      "reserved",
      "maintenance",
      "damaged",
    ];
    const away: StockItemStatus[] = [
      "checked_out",
      "in_transit",
      "missing",
      "retired",
    ];
    for (const status of onHand)
      expect(isStockItemOnHand({ status })).toBe(true);
    for (const status of away)
      expect(isStockItemOnHand({ status })).toBe(false);

    expect(isStockItemReadyForKit({ status: "available" }, false)).toBe(true);
    expect(isStockItemReadyForKit({ status: "reserved" }, false)).toBe(false);
    expect(isStockItemReadyForKit({ status: "reserved" }, true)).toBe(true);
    expect(isStockItemReadyForKit({ status: "checked_out" }, true)).toBe(false);
    expect(isStockItemReadyForKit({ status: "maintenance" }, true)).toBe(false);
  });

  it("deduplicates items, counts unmeasured separately, and suppresses packed volume while keeping weight", () => {
    const parent = stockMeasureItem(1, {
      heightMm: 500,
      lengthMm: 500,
      weightG: 12_000,
      widthMm: 400,
    });
    const packedUnit = stockMeasureItem(2, {
      heightMm: null,
      lengthMm: null,
      weightG: 2000,
      widthMm: null,
    });
    const partialBulk = stockMeasureItem(3, {
      heightMm: 100,
      lengthMm: 100,
      quantity: 10,
      trackingMode: "bulk",
      weightG: 500,
      widthMm: 100,
    });
    const unmeasured = stockMeasureItem(4, {
      heightMm: null,
      lengthMm: null,
      quantity: 2,
      trackingMode: "bulk",
      weightG: null,
      widthMm: null,
    });
    const links = [
      stockKitLink(1, 2, { packedInsideParent: true, quantityRequired: 1 }),
      stockKitLink(1, 3, { packedInsideParent: true, quantityRequired: 2 }),
    ];

    const summary = summarizeStockCollection(
      [parent, parent, packedUnit, partialBulk, unmeasured],
      links,
    );

    expect(summary).toEqual({
      footprintCm2: {
        measuredItems: 3,
        total: 2000 + 0 + 800,
        unmeasuredItems: 1,
      },
      itemCount: 4,
      totalQuantity: 14,
      volumeCm3: {
        measuredItems: 3,
        total: 100_000 + 0 + 8000,
        unmeasuredItems: 1,
      },
      weightG: {
        measuredItems: 3,
        total: 12_000 + 2000 + 5000,
        unmeasuredItems: 1,
      },
    });
  });

  it("walks multi-level packed chains and stops cleanly on corrupted packed cycles", () => {
    const grand = stockMeasureItem(1, {
      heightMm: 500,
      lengthMm: 500,
      widthMm: 500,
    });
    const leaf = stockMeasureItem(3, {
      heightMm: 100,
      lengthMm: 100,
      widthMm: 100,
    });
    const chain = [
      stockKitLink(1, 2, { packedInsideParent: true }),
      stockKitLink(2, 3, { packedInsideParent: true }),
    ];
    expect(summarizeStockCollection([grand, leaf], chain).volumeCm3.total).toBe(
      125_000,
    );
    expect(summarizeStockCollection([leaf], chain).volumeCm3.total).toBe(1000);

    const cyclic = [
      stockKitLink(10, 11, { packedInsideParent: true }),
      stockKitLink(11, 10, { packedInsideParent: true }),
    ];
    expect(
      summarizeStockCollection([stockMeasureItem(10)], cyclic).volumeCm3.total,
    ).toBe(2000);
  });

  it("computes location subtree capacity meters, overload flags, zero caps, and excludes away items", () => {
    const locations = [
      loc(1, { maxWeightG: 20_000 }),
      loc(2, {
        innerHeightMm: 200,
        innerLengthMm: 200,
        innerWidthMm: 200,
        maxWeightG: 10_000,
        parentId: 1,
      }),
      loc(3, { maxVolumeCm3: 0, maxWeightG: 0, parentId: 1 }),
    ];
    const items = [
      stockMeasureItem(1, { locationId: 2, weightG: 12_000 }),
      stockMeasureItem(2, {
        locationId: 2,
        status: "checked_out",
        weightG: 50_000,
      }),
      stockMeasureItem(3, { locationId: 3, weightG: 500 }),
      stockMeasureItem(4, { locationId: 1, weightG: null }),
    ];

    expect([...locationSubtreeIds(locations, 999)]).toEqual([]);
    expect([...locationSubtreeIds(locations, 1)].toSorted()).toEqual([1, 2, 3]);

    const caps = locationCapacities(locations, items, []);
    expect(caps.get(1)).toEqual({
      footprintCm2: { measuredItems: 3, total: 600, unmeasuredItems: 0 },
      itemCount: 3,
      totalQuantity: 3,
      volumeCm3: {
        max: null,
        overloaded: false,
        percent: null,
        remaining: null,
        unmeasuredItems: 0,
        used: 6000,
      },
      weightG: {
        max: 20_000,
        overloaded: false,
        percent: 63,
        remaining: 7500,
        unmeasuredItems: 1,
        used: 12_500,
      },
    });
    expect(caps.get(2)?.weightG).toEqual({
      max: 10_000,
      overloaded: true,
      percent: 120,
      remaining: -2000,
      unmeasuredItems: 0,
      used: 12_000,
    });
    expect(caps.get(2)?.volumeCm3).toEqual({
      max: 8000,
      overloaded: false,
      percent: 25,
      remaining: 6000,
      unmeasuredItems: 0,
      used: 2000,
    });
    expect(caps.get(3)?.weightG).toEqual({
      max: 0,
      overloaded: true,
      percent: null,
      remaining: -500,
      unmeasuredItems: 0,
      used: 500,
    });
  });
});
