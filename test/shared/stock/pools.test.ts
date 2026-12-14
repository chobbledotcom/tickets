/** Pure rules and wire schemas for stock pools and pool listing links. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  attachPoolListingRefusalOrNull,
  STOCK_POOL_FAILURE_STATUS,
  STOCK_POOL_LISTING_FAILURE_STATUS,
  StockPoolListingRowSchema,
  StockPoolRowSchema,
} from "#shared/stock/pools.ts";

describe("stock pool rules", () => {
  it("maps each pool and pool-listing failure to its HTTP status", () => {
    expect(STOCK_POOL_FAILURE_STATUS).toEqual({
      name_taken: 400,
      notFound: 404,
      pool_in_use: 409,
    });
    expect(STOCK_POOL_LISTING_FAILURE_STATUS).toEqual({
      listing_already_attached: 409,
      listing_missing: 400,
      notFound: 404,
    });
  });

  it("refuses attaching a listing already linked to the pool", () => {
    expect(attachPoolListingRefusalOrNull({ alreadyAttached: false })).toBe(
      null,
    );
    expect(attachPoolListingRefusalOrNull({ alreadyAttached: true })).toBe(
      "listing_already_attached",
    );
  });

  it("validates pool and pool-listing wire shapes", () => {
    expect(
      v.parse(StockPoolRowSchema, { id: 3, name: "3m Bell Tent" }),
    ).toEqual({ id: 3, name: "3m Bell Tent" });
    expect(
      v.parse(StockPoolListingRowSchema, {
        listing_id: 7,
        pool_id: 3,
        quantity_required: 2,
      }),
    ).toEqual({ listing_id: 7, pool_id: 3, quantity_required: 2 });
    expect(
      v.safeParse(StockPoolListingRowSchema, {
        listing_id: 7,
        pool_id: 3,
        quantity_required: 0,
      }).success,
    ).toBe(false);
  });
});
