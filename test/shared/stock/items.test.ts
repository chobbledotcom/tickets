/** The rules of a stock item save, and the status of each refusal. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  STOCK_ITEM_FAILURE_STATUS,
  type StockItemFacts,
  stockItemRefusalOrNull,
  stockItemValues,
} from "#shared/stock/items.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

/** A single main item of a listing, new, in a location that is in use. */
const GOOD: StockItemFacts = {
  itemKind: "primary",
  listing: "found",
  location: { id: 4, status: "active" },
  quantity: 1,
  storedLocationId: null,
  trackingMode: "unit",
};

/* jscpd:ignore-start -- static data, not code */
/** What changes in GOOD, and the verdict of the rules. */
const CASES: readonly (readonly [
  string,
  Partial<StockItemFacts>,
  ReturnType<typeof stockItemRefusalOrNull>,
])[] = [
  ["a single main item of a listing", {}, null],
  ["a single item with a quantity of 2", { quantity: 2 }, "quantity_unit"],
  ["a single item with a quantity of 0", { quantity: 0 }, "quantity_unit"],
  ["a batch of 40", { quantity: 40, trackingMode: "bulk" }, null],
  ["an empty batch", { quantity: 0, trackingMode: "bulk" }, null],
  ["a listing that does not exist", { listing: "missing" }, "listing_missing"],
  ["a main item with no listing", { listing: null }, "listing_required"],
  [
    "an accessory with no listing",
    { itemKind: "accessory", listing: null },
    null,
  ],
  [
    "an accessory of a listing that does not exist",
    { itemKind: "accessory", listing: "missing" },
    "listing_missing",
  ],
  ["a location that does not exist", { location: null }, "location_missing"],
  [
    "a new item in a full location",
    { location: { id: 4, status: "full" } },
    "location_closed",
  ],
  [
    "an item that moves to a location in quarantine",
    { location: { id: 4, status: "quarantine" }, storedLocationId: 9 },
    "location_closed",
  ],
  [
    "an item that stays in a location that is now full",
    { location: { id: 4, status: "full" }, storedLocationId: 4 },
    null,
  ],
  ["an item that moves to a location in use", { storedLocationId: 9 }, null],
  [
    "a wrong quantity answers before a wrong listing",
    { listing: "missing", quantity: 2 },
    "quantity_unit",
  ],
  [
    "a wrong listing answers before a wrong location",
    { listing: null, location: null },
    "listing_required",
  ],
];

/** The status of each reason. This table is independent of production. */
const STATUSES = {
  listing_missing: 400,
  listing_required: 400,
  location_closed: 409,
  location_missing: 400,
  notFound: 404,
  quantity_unit: 400,
  sku_taken: 400,
  stale: 409,
};
/* jscpd:ignore-end */

describe("stock item rules", () => {
  it("answers the verdict of each save", () => {
    expect(
      CASES.map(([what, facts]) => [
        what,
        stockItemRefusalOrNull({ ...GOOD, ...facts }),
      ]),
    ).toEqual(CASES.map(([what, , verdict]) => [what, verdict]));
  });

  it("gives each reason its HTTP status", () => {
    expect(STOCK_ITEM_FAILURE_STATUS).toEqual(STATUSES);
  });

  it("keeps a SKU trimmed and in capitals", () => {
    expect([" tent-01 ", "TENT-01", "Tent 1"].map(stockKeyText)).toEqual([
      "TENT-01",
      "TENT-01",
      "TENT 1",
    ]);
  });

  it("fills each value that a save leaves out", () => {
    expect(stockItemValues({})).toEqual({
      itemKind: "primary",
      listingId: null,
      quantity: 1,
      trackingMode: "unit",
    });
  });

  it("keeps each value that a save names, also a zero", () => {
    const named = {
      itemKind: "accessory",
      listingId: 0,
      quantity: 0,
      trackingMode: "bulk",
    };
    expect(stockItemValues(named)).toEqual(named);
  });

  it("refuses a blank kind and a blank count mode, and fills neither", () => {
    expect(() => stockItemValues({ itemKind: "" })).toThrow();
    expect(() => stockItemValues({ trackingMode: "" })).toThrow();
  });
});
