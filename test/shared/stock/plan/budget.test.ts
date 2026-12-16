import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { planForecastGroups } from "#shared/stock/plan/search.ts";
import type { PlanCatalog } from "#shared/stock/plan/verify.ts";
import {
  JUNE_FRI,
  JUNE_SAT,
  JUNE_SUN,
  JUNE_WEEKEND,
  stockDemandItem,
  stockKitLink,
  stockPlanBooking,
} from "#test-utils/stock-fixtures.ts";

const poolPlan = (memberCount: number, quantityRequired = 1) => ({
  allocations: [],
  bookings: [stockPlanBooking(1, 1)],
  catalog: {
    itemLinks: [],
    items: Array.from({ length: memberCount }, (_, index) =>
      stockDemandItem(memberCount - index, { poolId: 10 }),
    ),
    kitLinks: [],
    poolLinks: [{ listingId: 1, poolId: 10, quantityRequired }],
  },
  displayDays: [JUNE_SAT.startDay],
  today: JUNE_FRI.startDay,
});

describe("stock plan search limits", () => {
  it("proves a pool shortage with no members or too few units", () => {
    for (const size of [0, 1]) {
      const input = { ...poolPlan(size, 2), nodeBudget: 1 + size };
      expect(planForecastGroups(input)[0]?.result).toEqual({
        day: JUNE_SAT.startDay,
        kind: "short",
        missing: 2 - size,
        resourceId: 10,
        resourceKind: "pool",
      });
    }
  });

  it("cannot rule out a plan when the next slot comparison costs too much", () => {
    const [group] = planForecastGroups({
      ...poolPlan(1),
      bookings: [1, 2, 3].map((id) => stockPlanBooking(id, 1)),
      nodeBudget: 6,
    });
    expect(group?.result).toEqual({ kind: "not_verified" });
  });

  it("checks the first 12 of 24 units without a second combination", () => {
    const plan = poolPlan(24, 12);
    const firstCheck = 1 + 24 + 12 + 1;
    const resultAt = (nodeBudget: number) =>
      planForecastGroups({ ...plan, nodeBudget })[0]?.result;
    expect(resultAt(firstCheck - 1)).toEqual({ kind: "not_verified" });
    expect(resultAt(firstCheck)).toEqual({
      kind: "suggested",
      picks: Array.from({ length: 12 }, (_, index) => ({
        listingAttendeeId: 1,
        quantity: 1,
        stockItemId: index + 1,
      })),
    });
  });

  it("charges each slot and each pool member before it can prove a shortage", () => {
    const input = {
      ...poolPlan(1),
      bookings: [stockPlanBooking(1, 1), stockPlanBooking(2, 1)],
    };
    // Two slots, one member and one choice. Then one slot and one busy member.
    for (const nodeBudget of [0, 1, 2, 3, 4, 5]) {
      expect(planForecastGroups({ ...input, nodeBudget })[0]?.result).toEqual({
        kind: "not_verified",
      });
    }
    expect(planForecastGroups({ ...input, nodeBudget: 6 })[0]?.result).toEqual({
      day: JUNE_SAT.startDay,
      kind: "short",
      missing: 1,
      resourceId: 10,
      resourceKind: "pool",
    });
  });

  it("returns to the first order when the second needs its only free unit", () => {
    const [group] = planForecastGroups({
      ...poolPlan(2),
      allocations: [
        {
          listingAttendeeId: 3,
          quantity: 1,
          status: "reserved",
          stockItemId: 2,
          window: JUNE_SUN,
        },
      ],
      bookings: [stockPlanBooking(1, 1), stockPlanBooking(2, 1, JUNE_WEEKEND)],
    });
    expect(group?.result).toEqual({
      kind: "suggested",
      picks: [
        { listingAttendeeId: 1, quantity: 1, stockItemId: 2 },
        { listingAttendeeId: 2, quantity: 1, stockItemId: 1 },
      ],
    });
  });

  it("keeps the first bulk quantity that fits the available accessories", () => {
    const input = poolPlan(2, 3);
    const bulk = { quantity: 3, trackingMode: "bulk" } as const;
    const catalog: PlanCatalog = {
      ...input.catalog,
      items: [
        stockDemandItem(1, { ...bulk, poolId: 10 }),
        stockDemandItem(2, { ...bulk, poolId: 10 }),
        stockDemandItem(3, { trackingMode: "bulk" }),
      ],
      kitLinks: [stockKitLink(1, 3, { quantityRequired: 1 })],
    };
    expect(planForecastGroups({ ...input, catalog })[0]?.result).toEqual({
      kind: "suggested",
      picks: [
        { listingAttendeeId: 1, quantity: 1, stockItemId: 1 },
        { listingAttendeeId: 1, quantity: 2, stockItemId: 2 },
        { listingAttendeeId: 1, quantity: 1, stockItemId: 3 },
      ],
    });
  });

  it("withholds only the group that contains an incomplete booking", () => {
    const [partial, complete] = planForecastGroups({
      ...poolPlan(2),
      bookings: [
        stockPlanBooking(1, 1),
        stockPlanBooking(2, 1),
        stockPlanBooking(3, 1, JUNE_SUN),
      ],
      displayDays: [JUNE_SAT.startDay, JUNE_SUN.startDay],
      incompleteBookingIds: new Set([2]),
    });
    expect(partial).toMatchObject({
      bookingIds: [1, 2],
      notes: [],
      result: { kind: "not_verified" },
      review: null,
    });
    expect(complete?.result).toEqual({
      kind: "suggested",
      picks: [{ listingAttendeeId: 3, quantity: 1, stockItemId: 1 }],
    });
  });
});
