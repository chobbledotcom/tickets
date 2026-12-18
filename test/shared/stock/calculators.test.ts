import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  locationCapacities,
  summarizeStockCollection,
} from "#shared/stock/calculators.ts";
import { formatAreaCm2 } from "#shared/stock/format.ts";
import { locationSubtreeIds } from "#shared/stock/hierarchy.ts";
import {
  isStockItemOnHand,
  isStockItemReadyForKit,
  isStockItemReserved,
  STOCK_ITEM_ON_HAND_STATUSES,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  stockCapacityLocation,
  stockKitLink,
  stockMeasureItem,
} from "#test/shared/stock/stock-measure-fixtures.ts";

const cube = (sideMm: number) => ({
  heightMm: sideMm,
  lengthMm: sideMm,
  widthMm: sideMm,
});

describe("stock calculators", () => {
  it("formats areas in cm² and m²", () => {
    expect(formatAreaCm2(250)).toBe("250 cm²");
    expect(formatAreaCm2(15_000)).toBe("1.5 m²");
  });

  it("rounds space up once for the whole count, not once for each unit", () => {
    const beads = stockMeasureItem(1, {
      ...cube(5),
      quantity: 1000,
      trackingMode: "bulk",
    });
    const summary = summarizeStockCollection([beads]);
    expect(summary.volumeCm3.total).toBe(125);
    expect(summary.footprintCm2.total).toBe(250);

    const oneOdd = summarizeStockCollection([stockMeasureItem(2, cube(11))]);
    expect(oneOdd.volumeCm3.total).toBe(2);
    expect(oneOdd.footprintCm2.total).toBe(2);

    const bin = stockCapacityLocation(1, {
      innerHeightMm: 100,
      innerLengthMm: 100,
      innerWidthMm: 100,
    });
    expect(locationCapacities([bin], [beads], []).get(1)?.volumeCm3).toEqual({
      max: 1000,
      measuredItems: 1,
      overloaded: false,
      packedInside: 0,
      percent: 13,
      remaining: 875,
      unmeasuredItems: 0,
      used: 125,
    });
  });

  it("derives on-hand, reserved, and kit-ready status predicates from the item machine", () => {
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
    expect([...STOCK_ITEM_ON_HAND_STATUSES].toSorted()).toEqual(
      onHand.toSorted(),
    );

    expect(isStockItemReserved({ status: "reserved" })).toBe(true);
    expect(isStockItemReserved({ status: "available" })).toBe(false);

    expect(isStockItemReadyForKit({ status: "available" }, false)).toBe(true);
    expect(isStockItemReadyForKit({ status: "available" }, true)).toBe(true);
    expect(isStockItemReadyForKit({ status: "reserved" }, false)).toBe(false);
    expect(isStockItemReadyForKit({ status: "reserved" }, true)).toBe(true);
    expect(isStockItemReadyForKit({ status: "checked_out" }, true)).toBe(false);
    expect(isStockItemReadyForKit({ status: "maintenance" }, true)).toBe(false);
  });

  it("deduplicates items, counts unmeasured items apart, and names packed space apart from loose space", () => {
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
      ...cube(100),
      quantity: 10,
      trackingMode: "bulk",
      weightG: 500,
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
        measuredItems: 2,
        packedInside: 200,
        total: 2800,
        unmeasuredItems: 2,
      },
      itemCount: 4,
      totalQuantity: 14,
      volumeCm3: {
        measuredItems: 2,
        packedInside: 2000,
        total: 108_000,
        unmeasuredItems: 2,
      },
      weightG: {
        measuredItems: 3,
        total: 19_000,
        unmeasuredItems: 1,
      },
    });
  });

  it("packs an item only inside its own parent, and only when that parent is in the set", () => {
    const grand = stockMeasureItem(1, cube(500));
    const middle = stockMeasureItem(2, cube(200));
    const leaf = stockMeasureItem(3, cube(100));
    const chain = [
      stockKitLink(1, 2, { packedInsideParent: true }),
      stockKitLink(2, 3, { packedInsideParent: true }),
    ];
    expect(summarizeStockCollection([grand, leaf], chain).volumeCm3).toEqual({
      measuredItems: 2,
      packedInside: 0,
      total: 126_000,
      unmeasuredItems: 0,
    });
    expect(
      summarizeStockCollection([grand, middle, leaf], chain).volumeCm3,
    ).toEqual({
      measuredItems: 3,
      packedInside: 9000,
      total: 125_000,
      unmeasuredItems: 0,
    });
    expect(summarizeStockCollection([leaf], chain).volumeCm3.total).toBe(1000);
    expect(
      summarizeStockCollection([grand, leaf], [stockKitLink(1, 3)]).volumeCm3
        .total,
    ).toBe(126_000);
  });

  it("packs the units that every unit of the parent holds, and leaves the rest loose", () => {
    const cases = stockMeasureItem(10, {
      ...cube(100),
      quantity: 5,
      trackingMode: "bulk",
    });
    const straps = (quantity: number) =>
      stockMeasureItem(11, { ...cube(100), quantity, trackingMode: "bulk" });
    const links = [
      stockKitLink(10, 11, { packedInsideParent: true, quantityRequired: 2 }),
    ];
    const volumeWith = (quantity: number) =>
      summarizeStockCollection([cases, straps(quantity)], links).volumeCm3;
    expect(volumeWith(10)).toMatchObject({ packedInside: 10_000, total: 5000 });
    expect(volumeWith(12)).toMatchObject({ packedInside: 10_000, total: 7000 });
    expect(volumeWith(3)).toMatchObject({ packedInside: 3000, total: 5000 });
  });

  it("computes location subtree capacity meters, overload flags, zero caps, and excludes away items", () => {
    const locations = [
      stockCapacityLocation(1, { maxWeightG: 20_000 }),
      stockCapacityLocation(2, {
        innerHeightMm: 200,
        innerLengthMm: 200,
        innerWidthMm: 200,
        maxWeightG: 10_000,
        parentId: 1,
      }),
      stockCapacityLocation(3, {
        maxVolumeCm3: 0,
        maxWeightG: 0,
        parentId: 1,
      }),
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

    expect([...locationSubtreeIds(locations)(999)]).toEqual([]);
    expect([...locationSubtreeIds(locations)(1)].toSorted()).toEqual([1, 2, 3]);

    const caps = locationCapacities(locations, items, []);
    expect(caps.get(1)).toEqual({
      footprintCm2: {
        measuredItems: 3,
        packedInside: 0,
        total: 600,
        unmeasuredItems: 0,
      },
      itemCount: 3,
      totalQuantity: 3,
      volumeCm3: {
        max: null,
        measuredItems: 3,
        overloaded: false,
        packedInside: 0,
        percent: null,
        remaining: null,
        unmeasuredItems: 0,
        used: 6000,
      },
      weightG: {
        max: 20_000,
        measuredItems: 2,
        overloaded: false,
        percent: 63,
        remaining: 7500,
        unmeasuredItems: 1,
        used: 12_500,
      },
    });
    expect(caps.get(2)?.weightG).toEqual({
      max: 10_000,
      measuredItems: 1,
      overloaded: true,
      percent: 120,
      remaining: -2000,
      unmeasuredItems: 0,
      used: 12_000,
    });
    expect(caps.get(2)?.volumeCm3).toEqual({
      max: 8000,
      measuredItems: 1,
      overloaded: false,
      packedInside: 0,
      percent: 25,
      remaining: 6000,
      unmeasuredItems: 0,
      used: 2000,
    });
    expect(caps.get(3)?.weightG).toEqual({
      max: 0,
      measuredItems: 1,
      overloaded: true,
      percent: null,
      remaining: -500,
      unmeasuredItems: 0,
      used: 500,
    });
  });

  it("tells a full location from an overloaded one, and unknown load from zero load", () => {
    const locations = [
      stockCapacityLocation(1, { maxWeightG: 1000 }),
      stockCapacityLocation(2, { maxWeightG: 1000 }),
    ];
    const caps = locationCapacities(
      locations,
      [
        stockMeasureItem(1, { locationId: 1, weightG: 1000 }),
        stockMeasureItem(2, { locationId: 2, weightG: null }),
      ],
      [],
    );
    expect(caps.get(1)?.weightG).toEqual({
      max: 1000,
      measuredItems: 1,
      overloaded: false,
      percent: 100,
      remaining: 0,
      unmeasuredItems: 0,
      used: 1000,
    });
    expect(caps.get(2)?.weightG).toEqual({
      max: 1000,
      measuredItems: 0,
      overloaded: false,
      percent: 0,
      remaining: 1000,
      unmeasuredItems: 1,
      used: 0,
    });
  });

  it("packs in place only when parent and accessory are at the same location and both on hand or both away, preserving subtree additivity", () => {
    const locations = [
      stockCapacityLocation(1),
      stockCapacityLocation(2, { parentId: 1 }),
      stockCapacityLocation(3, { parentId: 1 }),
    ];
    const tent = stockMeasureItem(1, { ...cube(200), locationId: 2 });
    const pegsOtherBin = stockMeasureItem(2, { ...cube(100), locationId: 3 });
    const awayTent = stockMeasureItem(3, {
      ...cube(200),
      locationId: 2,
      status: "checked_out",
    });
    const pegsHere = stockMeasureItem(4, { ...cube(100), locationId: 2 });
    const links = [
      stockKitLink(1, 2, { packedInsideParent: true }),
      stockKitLink(3, 4, { packedInsideParent: true }),
    ];

    const caps = locationCapacities(
      locations,
      [tent, pegsOtherBin, awayTent, pegsHere],
      links,
    );
    const parentVol = caps.get(1)?.volumeCm3;
    const binAVol = caps.get(2)?.volumeCm3;
    const binBVol = caps.get(3)?.volumeCm3;
    expect(binAVol?.used).toBe(9000);
    expect(binBVol?.used).toBe(1000);
    expect(parentVol?.used).toBe((binAVol?.used ?? 0) + (binBVol?.used ?? 0));
    expect(parentVol?.packedInside).toBe(0);

    // A parent that is away leaves its accessory loose in place,
    // while assembled kit rollups pack across locations and statuses.
    expect(
      summarizeStockCollection([awayTent, pegsHere], links).volumeCm3,
    ).toMatchObject({ packedInside: 0, total: 9000 });
    // A parent and its accessory that are away together stay packed.
    const awayPegs = stockMeasureItem(5, {
      ...cube(100),
      locationId: 2,
      status: "checked_out",
    });
    expect(
      summarizeStockCollection(
        [awayTent, awayPegs],
        [stockKitLink(3, 5, { packedInsideParent: true })],
      ).volumeCm3,
    ).toMatchObject({ packedInside: 1000, total: 8000 });
    expect(
      summarizeStockCollection([tent, pegsOtherBin], links).volumeCm3,
    ).toMatchObject({ packedInside: 0, total: 9000 });
    expect(
      summarizeStockCollection([tent, pegsOtherBin], links, "assembled")
        .volumeCm3,
    ).toMatchObject({ packedInside: 1000, total: 8000 });
  });
});
