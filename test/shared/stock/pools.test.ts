import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  attachPoolListingRefusalOrNull,
  groupItemsByPool,
  poolSupplyCounts,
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

  it("groups items by pool including standalone items and counts live supply", () => {
    const items = [
      {
        id: 1,
        poolId: 2,
        quantity: 3,
        status: "available" as const,
        trackingMode: "bulk" as const,
      },
      {
        id: 2,
        poolId: 2,
        quantity: 1,
        status: "reserved" as const,
        trackingMode: "unit" as const,
      },
      {
        id: 3,
        poolId: 2,
        quantity: 1,
        status: "checked_out" as const,
        trackingMode: "unit" as const,
      },
      {
        id: 4,
        poolId: 2,
        quantity: 4,
        status: "maintenance" as const,
        trackingMode: "bulk" as const,
      },
      {
        id: 5,
        poolId: 2,
        quantity: 2,
        status: "damaged" as const,
        trackingMode: "bulk" as const,
      },
      {
        id: 6,
        poolId: 2,
        quantity: 5,
        status: "retired" as const,
        trackingMode: "bulk" as const,
      },
      {
        id: 7,
        poolId: null,
        quantity: 1,
        status: "missing" as const,
        trackingMode: "unit" as const,
      },
      {
        id: 8,
        poolId: 2,
        quantity: 2,
        status: "reserved" as const,
        trackingMode: "bulk" as const,
      },
    ];
    const grouped = groupItemsByPool(items);
    expect(grouped.get(2)?.map((item) => item.id)).toEqual([
      1, 2, 3, 4, 5, 6, 8,
    ]);
    expect(grouped.get(null)?.map((item) => item.id)).toEqual([7]);
    expect(poolSupplyCounts(grouped.get(2) ?? [])).toEqual({
      outOfServiceCount: 8,
      usableCount: 5,
    });
    expect(poolSupplyCounts(grouped.get(null) ?? [])).toEqual({
      outOfServiceCount: 1,
      usableCount: 0,
    });
  });
});
