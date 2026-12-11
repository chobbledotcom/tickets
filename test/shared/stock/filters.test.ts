import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  applyStockItemFilters,
  EMPTY_STOCK_FILTERS,
  type FilterableStockItem,
  hasActiveStockFilters,
  parseStockItemFilters,
  stockFilterHref,
} from "#shared/stock/filters.ts";
import { MAX_WEIGHT_G } from "#shared/stock/primitives.ts";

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
  it("parses valid query parameters, deduplicates statuses, and builds round-trip hrefs", () => {
    const params = new URLSearchParams(
      "location_id=4&include_sublocations=0&listing_id=9&status=reserved,available&status=reserved&item_kind=accessory&tracking_mode=bulk&kit_state=incomplete&measured=missing_dims&min_weight_g=100&max_weight_g=5000&q=%20cable%20&attribute_2=7&attribute_1=3",
    );
    const { errors, filters } = parseStockItemFilters(params, {
      attributesEnabled: true,
    });
    expect(errors).toEqual([]);
    expect(hasActiveStockFilters(filters)).toBe(true);
    expect(hasActiveStockFilters(EMPTY_STOCK_FILTERS)).toBe(false);
    expect(filters).toEqual({
      attributes: new Map([
        [2, 7],
        [1, 3],
      ]),
      includeSublocations: false,
      itemKind: "accessory",
      kitState: "incomplete",
      listingId: 9,
      locationId: 4,
      maxWeightG: 5000,
      measured: "missing_dims",
      minWeightG: 100,
      q: "cable",
      statuses: ["available", "reserved"],
      trackingMode: "bulk",
    });
    expect(stockFilterHref("/admin/stock/items", filters)).toBe(
      "/admin/stock/items?location_id=4&include_sublocations=0&listing_id=9&status=available%2Creserved&item_kind=accessory&tracking_mode=bulk&kit_state=incomplete&measured=missing_dims&min_weight_g=100&max_weight_g=5000&q=cable&attribute_1=3&attribute_2=7",
    );
    expect(stockFilterHref("/admin/stock/items", EMPTY_STOCK_FILTERS)).toBe(
      "/admin/stock/items",
    );
  });

  it("reports validation errors for invalid query values, reversed weight bounds, and disabled attributes", () => {
    const bad = parseStockItemFilters(
      new URLSearchParams(
        "location_id=0&include_sublocations=maybe&listing_id=abc&status=bogus&item_kind=other&tracking_mode=pile&kit_state=broken&measured=partial&min_weight_g=-1&max_weight_g=999999999999&attribute_1=5",
      ),
      { attributesEnabled: false },
    );
    expect(bad.errors).toEqual([
      "attribute filters need attributes turned on",
      "include_sublocations must be 0 or 1",
      "item_kind must be primary or accessory",
      "kit_state must be complete, incomplete, or no_accessories",
      "listing_id must be a positive whole number",
      "location_id must be a positive whole number",
      `max_weight_g must be a whole number from 0 to ${MAX_WEIGHT_G}`,
      "measured must be complete, missing_weight, or missing_dims",
      `min_weight_g must be a whole number from 0 to ${MAX_WEIGHT_G}`,
      "status must name valid stock item statuses",
      "tracking_mode must be unit or bulk",
    ]);

    const badAttr = parseStockItemFilters(
      new URLSearchParams("attribute_0=5&attribute_2=abc"),
      { attributesEnabled: true },
    );
    expect(badAttr.errors).toEqual([
      "attribute_0 must be a positive whole number",
    ]);

    const reversed = parseStockItemFilters(
      new URLSearchParams("min_weight_g=500&max_weight_g=100"),
      { attributesEnabled: true },
    );
    expect(reversed.errors).toEqual([
      "min_weight_g cannot be greater than max_weight_g",
    ]);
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
      attributesByItem: new Map([
        [
          1,
          [
            {
              id: 1,
              name: "Power",
              options: [
                { attributeId: 1, id: 10, sortOrder: 1, text: "Mains" },
              ],
              scope: "stock" as const,
              sortOrder: 1,
            },
          ],
        ],
      ]),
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

    expect(
      applyStockItemFilters(
        items,
        { ...EMPTY_STOCK_FILTERS, attributes: new Map([[1, 10]]) },
        baseContext,
      ).map((i) => i.id),
    ).toEqual([1]);
  });
});
