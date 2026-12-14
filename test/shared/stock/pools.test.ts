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

  it("refuses a second link from the same listing to a pool", () => {
    const refusal = (alreadyAttached: boolean) =>
      attachPoolListingRefusalOrNull({ alreadyAttached });
    expect(refusal(false)).toBe(null);
    expect(refusal(true)).toBe("listing_already_attached");
  });

  it("requires a positive quantity on each pool link", () => {
    const pool = { id: 3, name: "3m Bell Tent" };
    const link = { listing_id: 7, pool_id: 3, quantity_required: 2 };
    expect(v.parse(StockPoolRowSchema, pool)).toEqual(pool);
    expect(v.parse(StockPoolListingRowSchema, link)).toEqual(link);
    const quantity = StockPoolListingRowSchema.entries.quantity_required;
    expect(v.is(quantity, 0)).toBe(false);
  });
});
