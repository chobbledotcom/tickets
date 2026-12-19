import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  type StockItemStatus,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";
import { poolSupplyCounts, StockPoolRowSchema } from "#shared/stock/pools.ts";

describe("stock pool supply", () => {
  it("requires an id of at least one and a name", () => {
    const pool = { id: 1, name: "Bell tents" };
    expect(v.parse(StockPoolRowSchema, pool)).toEqual(pool);
    expect(v.is(StockPoolRowSchema, { ...pool, id: 0 })).toBe(false);
    expect(v.is(StockPoolRowSchema, { id: 2 })).toBe(false);
  });

  const counts = {
    available: [1, 0, 5, 0],
    checked_out: [1, 0, 0, 5],
    damaged: [0, 1, 0, 5],
    in_transit: [0, 1, 0, 5],
    maintenance: [0, 1, 0, 5],
    missing: [0, 1, 0, 5],
    reserved: [1, 0, 0, 5],
    retired: [0, 0, 0, 0],
  } satisfies Record<StockItemStatus, [number, number, number, number]>;

  for (const status of StockItemStatusSchema.options) {
    it(`counts usable and out of service stock for ${status} units and batches`, () => {
      const item = { status };
      const unit = poolSupplyCounts([
        { ...item, quantity: 1, trackingMode: "unit" },
      ]);
      const batch = poolSupplyCounts([
        { ...item, quantity: 5, trackingMode: "bulk" },
      ]);
      expect([
        unit.usableCount,
        unit.outOfServiceCount,
        batch.usableCount,
        batch.outOfServiceCount,
      ]).toEqual(counts[status]);
    });
  }
});
