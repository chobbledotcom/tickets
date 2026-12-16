/** Pure rules of stock item to listing links. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { FormParams } from "#shared/form-data.ts";
import {
  AttachItemListingBodySchema,
  attachableListingChoicesFor,
  attachItemListingRefusalOrNull,
  readLinkTargetForm,
  STOCK_ITEM_LISTING_FAILURE_STATUS,
  StockItemListingRowSchema,
  UpdateItemListingBodySchema,
  updateItemListingRefusalOrNull,
} from "#shared/stock/item-listings.ts";

const UNIT = { status: "available" as const, trackingMode: "unit" as const };
const BULK = { status: "available" as const, trackingMode: "bulk" as const };

describe("stock item listing link rules", () => {
  describe("attachItemListingRefusalOrNull", () => {
    it("allows linking an active unit item with quantity 1 or a bulk item with any quantity", () => {
      expect(
        attachItemListingRefusalOrNull({
          alreadyAttached: false,
          item: UNIT,
          quantityRequired: 1,
        }),
      ).toBeNull();
      expect(
        attachItemListingRefusalOrNull({
          alreadyAttached: false,
          item: BULK,
          quantityRequired: 4,
        }),
      ).toBeNull();
    });

    it("checks duplicate before retired and retired before unit quantity", () => {
      const retiredUnit = {
        status: "retired" as const,
        trackingMode: "unit" as const,
      };
      expect(
        attachItemListingRefusalOrNull({
          alreadyAttached: true,
          item: retiredUnit,
          quantityRequired: 2,
        }),
      ).toBe("listing_already_attached");
      expect(
        attachItemListingRefusalOrNull({
          alreadyAttached: false,
          item: retiredUnit,
          quantityRequired: 2,
        }),
      ).toBe("item_retired");
      expect(
        attachItemListingRefusalOrNull({
          alreadyAttached: false,
          item: UNIT,
          quantityRequired: 2,
        }),
      ).toBe("listing_quantity_unit");
    });
  });

  describe("updateItemListingRefusalOrNull", () => {
    it("allows quantity 1 on unit items, multi-unit on bulk items, and refuses > 1 on unit items", () => {
      expect(
        updateItemListingRefusalOrNull({ item: UNIT, quantityRequired: 1 }),
      ).toBeNull();
      expect(
        updateItemListingRefusalOrNull({ item: BULK, quantityRequired: 5 }),
      ).toBeNull();
      expect(
        updateItemListingRefusalOrNull({ item: UNIT, quantityRequired: 2 }),
      ).toBe("listing_quantity_unit");
    });
  });

  describe("attachableListingChoicesFor", () => {
    it("keeps only listings not already linked to the item", () => {
      const listings = [
        { id: 1, name: "Weekend" },
        { id: 2, name: "Festival" },
        { id: 3, name: "Workshop" },
      ];
      expect(
        attachableListingChoicesFor(listings, [{ listingId: 2 }]).map(
          (l) => l.id,
        ),
      ).toEqual([3, 1]);
      expect(
        attachableListingChoicesFor(undefined, [{ listingId: 2 }]),
      ).toEqual([]);
    });
  });

  it("validates create, update, and row wire schemas with bounded quantities", () => {
    const maximum = Number.MAX_SAFE_INTEGER;
    const maxQty = 10_000;
    expect(v.parse(AttachItemListingBodySchema, { listing_id: 3 })).toEqual({
      listing_id: 3,
      quantity_required: 1,
    });
    expect(
      v.parse(AttachItemListingBodySchema, {
        listing_id: maximum,
        quantity_required: maxQty,
      }),
    ).toEqual({ listing_id: maximum, quantity_required: maxQty });
    expect(
      v.parse(UpdateItemListingBodySchema, { quantity_required: maxQty }),
    ).toEqual({ quantity_required: maxQty });
    expect(
      v.parse(StockItemListingRowSchema, {
        listing_id: 3,
        quantity_required: 2,
        stock_item_id: 7,
      }),
    ).toEqual({ listing_id: 3, quantity_required: 2, stock_item_id: 7 });
    for (const invalid of [-1, 0, 1.5, maximum + 1]) {
      expect(v.is(AttachItemListingBodySchema, { listing_id: invalid })).toBe(
        false,
      );
    }
    for (const invalid of [-1, 0, 1.5, maxQty + 1]) {
      expect(
        v.is(AttachItemListingBodySchema, {
          listing_id: 1,
          quantity_required: invalid,
        }),
      ).toBe(false);
      expect(
        v.is(UpdateItemListingBodySchema, { quantity_required: invalid }),
      ).toBe(false);
    }
    expect(v.is(UpdateItemListingBodySchema, {})).toBe(false);
  });

  it("reads link target forms through the API body schema", () => {
    const readListing = readLinkTargetForm("listingId", "listing_missing");
    const readItem = readLinkTargetForm("stockItemId", "item_missing");
    expect(
      readListing(
        new FormParams(
          new URLSearchParams({ listingId: " 5 ", quantityRequired: " 3 " }),
        ),
      ),
    ).toEqual({ ok: true, value: { id: 5, quantityRequired: 3 } });
    expect(
      readItem(
        new FormParams(
          new URLSearchParams({ quantityRequired: "  ", stockItemId: "7" }),
        ),
      ),
    ).toEqual({ ok: true, value: { id: 7, quantityRequired: 1 } });
    expect(
      readListing(new FormParams(new URLSearchParams({ listingId: "" }))),
    ).toEqual({ error: "listing_missing", ok: false });
    expect(
      readItem(new FormParams(new URLSearchParams({ stockItemId: "" }))),
    ).toEqual({ error: "item_missing", ok: false });
    expect(
      readListing(
        new FormParams(
          new URLSearchParams({ listingId: "5", quantityRequired: "0" }),
        ),
      ),
    ).toEqual({ error: "quantity_invalid", ok: false });
  });

  it("assigns every listing link failure an HTTP status", () => {
    expect(STOCK_ITEM_LISTING_FAILURE_STATUS).toEqual({
      item_retired: 409,
      listing_already_attached: 409,
      listing_missing: 400,
      listing_quantity_unit: 400,
      notFound: 404,
    });
  });
});
