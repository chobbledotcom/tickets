import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  applyStockItemFilters,
  EMPTY_STOCK_FILTERS,
  type FilterableStockItem,
  hasActiveStockFilters,
  type StockItemFilterState,
  stockFilterHref,
} from "#shared/stock/filters.ts";

const makeItem = (
  id: number,
  overrides: Partial<FilterableStockItem> = {},
): FilterableStockItem => ({
  heightMm: 100,
  id,
  itemKind: "primary",
  lengthMm: 200,
  locationId: 1,
  name: `Speaker ${id}`,
  quantity: 1,
  sku: `PA-0${id}`,
  status: "available",
  trackingMode: "unit",
  weightG: 10_000,
  widthMm: 150,
  ...overrides,
});

describe("stock item filters", () => {
  it("writes every filter into a link, and reports whether a filter is on", () => {
    const filters = {
      ...EMPTY_STOCK_FILTERS,
      attributes: new Map([
        [2, 7],
        [1, 3],
      ]),
      includeSublocations: false,
      itemKind: "accessory" as const,
      kitState: "incomplete" as const,
      listingId: 9,
      locationId: 4,
      maxWeightG: 5000,
      measured: "missing_dims" as const,
      minWeightG: 100,
      q: "cable",
      quantity: "on_hand" as const,
      statuses: ["available" as const, "reserved" as const],
      trackingMode: "bulk" as const,
    };
    expect(stockFilterHref("/admin/stock/items", filters)).toBe(
      "/admin/stock/items?location_id=4&include_sublocations=0&listing_id=9&status=available%2Creserved&quantity=on_hand&item_kind=accessory&tracking_mode=bulk&kit_state=incomplete&measured=missing_dims&min_weight_g=100&max_weight_g=5000&q=cable&attribute_1=3&attribute_2=7",
    );
    expect(stockFilterHref("/admin/stock/items", EMPTY_STOCK_FILTERS)).toBe(
      "/admin/stock/items",
    );
    expect(
      stockFilterHref("/admin/stock/items", {
        ...EMPTY_STOCK_FILTERS,
        includeSublocations: false,
      }),
    ).toBe("/admin/stock/items");

    expect(hasActiveStockFilters(EMPTY_STOCK_FILTERS)).toBe(false);
    const single: Partial<StockItemFilterState>[] = [
      { attributes: new Map([[1, 3]]) },
      { itemKind: "primary" },
      { kitState: "complete" },
      { listingId: 1 },
      { locationId: 1 },
      { maxWeightG: 0 },
      { measured: "complete" },
      { minWeightG: 0 },
      { q: "x" },
      { quantity: "on_hand" },
      { statuses: ["available"] },
      { trackingMode: "unit" },
    ];
    for (const one of single) {
      expect(hasActiveStockFilters({ ...EMPTY_STOCK_FILTERS, ...one })).toBe(
        true,
      );
    }
  });

  it("filters items across every criterion without treating unmeasured weight as zero", () => {
    const items = [
      makeItem(1, { locationId: 10, sku: "PA-01", weightG: 18_500 }),
      makeItem(2, {
        heightMm: null,
        itemKind: "accessory",
        locationId: 11,
        name: "XLR Cable",
        sku: "CBL-1",
        status: "reserved",
        trackingMode: "bulk",
        weightG: 500,
      }),
      makeItem(3, {
        locationId: 10,
        name: "Unweighed Stand",
        sku: "STND-1",
        weightG: null,
      }),
    ];
    const baseContext = {
      heldIds: new Set<number>(),
      kitReadinessByItem: new Map([
        [1, "complete" as const],
        [2, "no_accessories" as const],
        [3, "incomplete" as const],
      ]),
      listingItemIds: null,
      locationIds: null,
    };

    expect(
      applyStockItemFilters(items, EMPTY_STOCK_FILTERS, baseContext).map(
        (i) => i.id,
      ),
    ).toEqual([1, 2, 3]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, locationId: 10 },
        { ...baseContext, locationIds: new Set([10]) },
      ).map((i) => i.id),
    ).toEqual([1, 3]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, listingId: 5 },
        { ...baseContext, listingItemIds: new Set([2]) },
      ).map((i) => i.id),
    ).toEqual([2]);

    expect(
      applyStockItemFilters(
        items,
        {
          ...EMPTY_STOCK_FILTERS,
          itemKind: "accessory",
          statuses: ["reserved"],
          trackingMode: "bulk",
        },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([2]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, itemKind: "primary" },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([1, 3]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, trackingMode: "unit" },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([1, 3]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, minWeightG: 5000 },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([1]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, kitState: "incomplete" },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([3]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, measured: "complete" },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([1]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, measured: "missing_weight" },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([3]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, measured: "missing_dims" },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([2]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, maxWeightG: 1000, minWeightG: 0 },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([2]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, q: "cbl" },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([2]);

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, q: "unweighed" },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([3]);
    // The caller applies the attribute choices after this pass.
    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, attributes: new Map([[1, 10]]) },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([1, 2, 3]);
  });

  it("keeps a weight that equals a limit, and drops a weight one gram outside it", () => {
    const items = [
      makeItem(1, { weightG: 18_500 }),
      makeItem(2, { weightG: 500 }),
      makeItem(3, { weightG: null }),
    ];
    const context = {
      heldIds: new Set<number>(),
      kitReadinessByItem: new Map(),
      listingItemIds: null,
      locationIds: null,
    };
    const idsFor = (range: { maxWeightG?: number; minWeightG?: number }) =>
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, ...range },
        context,
      ).map((i) => i.id);
    expect(idsFor({ minWeightG: 500 })).toEqual([1, 2]);
    expect(idsFor({ minWeightG: 501 })).toEqual([1]);
    expect(idsFor({ maxWeightG: 500 })).toEqual([2]);
    expect(idsFor({ maxWeightG: 499 })).toEqual([]);
    expect(idsFor({ maxWeightG: 18_500, minWeightG: 18_500 })).toEqual([1]);
  });

  it("filters by status alone, by any missing length, and by search text in any case", () => {
    const items = [
      makeItem(1, { lengthMm: null }),
      makeItem(2, { status: "reserved", widthMm: null }),
      makeItem(3, {
        heightMm: null,
        name: "Tall Stand",
        status: "checked_out",
      }),
      makeItem(4, { status: "damaged" }),
    ];
    const context = {
      heldIds: new Set<number>(),
      kitReadinessByItem: new Map(),
      listingItemIds: null,
      locationIds: null,
    };
    const idsFor = (filters: Partial<StockItemFilterState>) =>
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, ...filters },
        context,
      ).map((i) => i.id);
    expect(idsFor({ statuses: ["reserved", "damaged"] })).toEqual([2, 4]);
    expect(idsFor({ quantity: "on_hand" })).toEqual([1, 2, 4]);
    expect(idsFor({ quantity: "on_hand", statuses: ["checked_out"] })).toEqual(
      [],
    );
    expect(idsFor({ measured: "missing_dims" })).toEqual([1, 2, 3]);
    expect(idsFor({ measured: "complete" })).toEqual([4]);
    expect(idsFor({ q: "TALL" })).toEqual([3]);
    expect(idsFor({ q: "pa-04" })).toEqual([4]);
  });
});
