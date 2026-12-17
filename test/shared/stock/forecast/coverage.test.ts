import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { byId } from "#fp";
import { computeStockForecast } from "#shared/stock/forecast/compute.ts";
import {
  coverBooking,
  indexDemand,
  lazyKitLookup,
  type StockResourceKey,
} from "#shared/stock/forecast/demand.ts";
import { KitQuantityOverflow } from "#shared/stock/kit-rollup.ts";
import { verifyGroupPlan } from "#shared/stock/plan/verify.ts";
import {
  JUNE_SAT,
  JUNE_SUN,
  JUNE_WEEKEND,
  stockAllocation,
  stockDemandItem,
  stockForecastBooking,
  stockKitLink,
} from "#test-utils/stock-fixtures.ts";

const today = JUNE_SAT.startDay;
const booking = { ...stockForecastBooking(7), window: JUNE_SAT };
const pool = { id: 10, name: "Lights" };
const member = (id: number) => stockDemandItem(id, { poolId: pool.id });
const link = { listingId: 1, poolId: pool.id, quantityRequired: 1 };

it("counts a hold only through its last day and keeps it separate from assignment", () => {
  const input = {
    allocations: [],
    bookings: [{ ...booking, window: JUNE_WEEKEND }],
    days: [today, JUNE_SUN.startDay],
    holds: [
      {
        firstDay: today,
        lastDay: JUNE_SUN.startDay,
        quantity: 2,
        stockItemId: 1,
      },
      { firstDay: today, lastDay: today, quantity: 1, stockItemId: 1 },
    ],
    itemLinks: [{ listingId: 1, quantityRequired: 3, stockItemId: 1 }],
    items: [stockDemandItem(1, { quantity: 5, trackingMode: "bulk" })],
    kitLinks: [],
    poolLinks: [],
    pools: [],
    today,
  };
  const forecast = computeStockForecast(input);
  expect(forecast.days.map((day) => day.resources[0])).toMatchObject([
    { allocated: 0, shortage: 1, unassigned: 3, usableSupply: 2 },
    { allocated: 0, shortage: 0, unassigned: 3, usableSupply: 3 },
  ]);
  expect(forecast.shortageDays).toBe(1);
});

it("omits kit requirements outside the forecast catalogue", () => {
  const lookup = lazyKitLookup({
    items: [member(1), stockDemandItem(3)],
    kitLinks: [stockKitLink(1, 2), stockKitLink(4, 3)],
  });
  expect(lookup(1)).toEqual([]);
  expect(lookup(4)).toEqual([]);
});

it("asks for a manual check instead of claiming a shortage when discovery stops", () => {
  const forecast = computeStockForecast({
    allocations: [stockAllocation(7, 3)],
    bookings: [booking],
    days: [today],
    itemLinks: [{ listingId: 1, quantityRequired: 1, stockItemId: 3 }],
    items: [member(1), member(2), stockDemandItem(3)],
    kitLinks: [],
    nodeBudget: 1,
    poolLinks: [link],
    pools: [pool],
    today,
  });
  expect(forecast.planGroups[0]?.result).toEqual({ kind: "not_verified" });
  expect(forecast.days[0]?.resources).toMatchObject([
    { manualCheck: true, shortage: 0, unassigned: 1 },
    { allocated: 1, shortage: 0, unassigned: 0 },
  ]);
  expect(
    forecast.days[0]?.resources
      .filter((row) => row.manualCheck)
      .map((row) => row.name),
  ).toEqual([pool.name]);
});

it("keeps a fixed member in its slot when a proposal needs another copy inside a nested kit", () => {
  const catalog = {
    itemLinks: [],
    items: [
      member(1),
      { ...member(2), quantity: 2, trackingMode: "bulk" as const },
      stockDemandItem(3),
      stockDemandItem(4, { quantity: 4, trackingMode: "bulk" }),
      stockDemandItem(5),
    ],
    kitLinks: [
      stockKitLink(1, 3, { packedInsideParent: true }),
      stockKitLink(3, 2),
      stockKitLink(2, 4, { quantityRequired: 2 }),
      stockKitLink(1, 5, { requiredInKit: false }),
    ],
    poolLinks: [{ ...link, quantityRequired: 2 }],
  };
  const fixed = [{ ...stockAllocation(7, 2), window: JUNE_SAT }];
  const index = indexDemand(catalog, byId(catalog.items));
  const committed = coverBooking(index, booking, fixed, { kind: "committed" });
  expect(committed.unresolvedPools).toEqual(new Map([[10, 1]]));
  expect(committed.outstanding).toEqual(
    new Map<StockResourceKey, number>([
      ["pool:10", 1],
      ["item:4", 4],
    ]),
  );
  const picks = [1, 2, 3, 4].map((stockItemId) => ({
    listingAttendeeId: 7,
    quantity: stockItemId === 4 ? 4 : 1,
    stockItemId,
  }));
  const proposal = coverBooking(index, booking, fixed, {
    kind: "proposed",
    picks,
  });
  expect(proposal.unresolvedPools.size).toBe(0);
  expect(proposal.allocated).toEqual(committed.allocated);
  expect(proposal.requirements).toEqual(
    new Map<StockResourceKey, number>([
      ["pool:10", 2],
      ["item:2", 1],
      ["item:3", 1],
      ["item:4", 4],
    ]),
  );
  const shared = { itemId: 2, listingAttendeeId: 7, quantity: 1 };
  expect(proposal.credits.filter((credit) => credit.itemId === 2)).toEqual([
    { ...shared, key: "item:2", source: "proposed" },
    { ...shared, key: "pool:10", source: "committed" },
  ]);
  const input = { allocations: fixed, bookings: [booking], catalog, today };
  expect(verifyGroupPlan({ ...input, picks }).ok).toBe(true);
  expect(
    verifyGroupPlan({
      ...input,
      picks: picks.filter((p) => p.stockItemId !== 2),
    }),
  ).toEqual({
    error: "extra_or_mismatch_pick",
    ok: false,
  });
});

it("expands only the credited kit and keeps surplus units occupied in either row order", () => {
  const items = [member(1), member(2), stockDemandItem(3), stockDemandItem(4)];
  const catalog = {
    itemLinks: [],
    items,
    kitLinks: [
      stockKitLink(2, 3, { quantityRequired: Number.MAX_SAFE_INTEGER }),
      stockKitLink(3, 4, { quantityRequired: 2 }),
    ],
    poolLinks: [link],
  };
  const index = indexDemand(catalog, byId(items));
  const claims = [stockAllocation(7, 1), stockAllocation(7, 2)];
  for (const rows of [claims, claims.toReversed()]) {
    const result = coverBooking(index, booking, rows, { kind: "committed" });
    expect(result.uncreditedByItem).toEqual(new Map([[2, 1]]));
    expect(result.requirements).toEqual(new Map([["pool:10", 1]]));
    const forecast = computeStockForecast({
      ...catalog,
      allocations: rows,
      bookings: [booking, stockForecastBooking(8, { window: JUNE_SAT })],
      days: [today],
      kitLinks: [],
      pools: [pool],
      today,
    });
    expect(forecast.days[0]?.resources).toMatchObject([
      { allocated: 1, needed: 2, shortage: 1, unassigned: 1, usableSupply: 1 },
    ]);
    expect(forecast.days[0]?.unassignedBookings).toMatchObject([
      { listingAttendeeId: 8, unassignedCount: 1 },
    ]);
  }
  expect(() =>
    coverBooking(index, booking, [stockAllocation(7, 2)], {
      kind: "committed",
    }),
  ).toThrow(KitQuantityOverflow);
});

it("does not increase Assigned when a suggested kit would use spare stock", () => {
  const items = [
    member(1),
    member(2),
    stockDemandItem(3, { quantity: 4, trackingMode: "bulk" }),
    stockDemandItem(4),
  ];
  const allocations = [
    stockAllocation(7, 3, { quantity: 4 }),
    stockAllocation(7, 4),
  ];
  const catalog = {
    itemLinks: [],
    items,
    kitLinks: [
      stockKitLink(1, 3, { quantityRequired: 3 }),
      stockKitLink(2, 3, { quantityRequired: 2 }),
      stockKitLink(1, 4),
    ],
    poolLinks: [link],
  };
  const index = indexDemand(catalog, byId(items));
  const committed = coverBooking(index, booking, allocations, {
    kind: "committed",
  });
  expect(committed.allocated).toEqual(new Map([["item:3", 2]]));
  const proposal = coverBooking(index, booking, allocations, {
    kind: "proposed",
    picks: [{ quantity: 1, stockItemId: 1 }],
  });
  expect(proposal.allocated).toEqual(committed.allocated);
  expect(proposal.uncreditedByItem).toEqual(new Map([[3, 1]]));
  const proposed = { listingAttendeeId: 7, quantity: 1, source: "proposed" };
  expect(proposal.credits.filter((row) => row.source === "proposed")).toEqual([
    { ...proposed, itemId: 1, key: "pool:10" },
    { ...proposed, itemId: 3, key: "item:3" },
    { ...proposed, itemId: 4, key: "item:4" },
  ]);
  const forecast = computeStockForecast({
    ...catalog,
    allocations,
    bookings: [booking],
    days: [today],
    pools: [pool],
    today,
  });
  expect(forecast.days[0]?.resources).toMatchObject([
    { allocated: 0, id: 10, needed: 1, shortage: 0 },
    { allocated: 2, id: 3, needed: 3, shortage: 0, usableSupply: 3 },
    { allocated: 0, id: 4, needed: 1, shortage: 0, usableSupply: 1 },
  ]);
});
