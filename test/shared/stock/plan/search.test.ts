import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { planForecastGroups } from "#shared/stock/plan/search.ts";
import type { PlanAllocation, PlanCatalog } from "#shared/stock/plan/verify.ts";
import { ForecastPlanGroupsSection } from "#templates/admin/stock/forecast-plans.tsx";
import {
  JUNE_FRI,
  JUNE_SAT,
  JUNE_SUN,
  JUNE_WEEKEND,
  juneDay,
  stockDemandItem,
  stockKitLink,
  stockPlanBooking,
} from "#test-utils/stock-fixtures.ts";

const THU = juneDay(11);
const FRI = juneDay(12);
const SAT = juneDay(13);
const SUN = juneDay(14);

const twoSpeakerCatalog = (
  cableQty: number,
  opts?: {
    readonly cablesA?: number;
    readonly cablesB?: number;
    readonly spkAStatus?: "available" | "maintenance" | "reserved";
    readonly spkBStatus?: "available" | "maintenance" | "reserved";
  },
): PlanCatalog => ({
  itemLinks: [{ listingId: 2, quantityRequired: 1, stockItemId: 1 }],
  items: [
    stockDemandItem(1, {
      name: "Speaker A",
      poolId: 10,
      sku: "SPK-A",
      status: opts?.spkAStatus ?? "available",
    }),
    stockDemandItem(2, {
      name: "Speaker B",
      poolId: 10,
      sku: "SPK-B",
      status: opts?.spkBStatus ?? "available",
    }),
    stockDemandItem(3, {
      name: "Power Cables",
      quantity: cableQty,
      sku: "CBL-01",
      trackingMode: "bulk",
    }),
  ],
  kitLinks: [
    stockKitLink(1, 3, { quantityRequired: opts?.cablesA ?? 2 }),
    stockKitLink(2, 3, { quantityRequired: opts?.cablesB ?? 3 }),
  ],
  poolLinks: [{ listingId: 1, poolId: 10, quantityRequired: 1 }],
});

describe("cross-order stock feasibility planner", () => {
  it("matches independent small-domain enumeration across cable counts and speaker states", () => {
    const bookings = [stockPlanBooking(1, 1), stockPlanBooking(2, 2)];
    for (const cableQty of [0, 1, 2, 3, 4, 5, 6]) {
      const catalog = twoSpeakerCatalog(cableQty);
      const expectedFeasible = cableQty >= 5;
      const groups = planForecastGroups({
        allocations: [],
        bookings,
        catalog,
        displayDays: [SAT],
        today: THU,
      });
      expect(groups).toHaveLength(1);
      const group = groups[0];
      if (expectedFeasible) {
        expect(group?.result).toEqual({
          kind: "suggested",
          picks: [
            { listingAttendeeId: 1, quantity: 1, stockItemId: 2 },
            { listingAttendeeId: 1, quantity: 3, stockItemId: 3 },
            { listingAttendeeId: 2, quantity: 1, stockItemId: 1 },
            { listingAttendeeId: 2, quantity: 2, stockItemId: 3 },
          ],
        });
        expect(group?.notes).toEqual([
          {
            blockingListingAttendeeId: 2,
            blockingSku: null,
            listingAttendeeId: 1,
            reason: "claimed_by_order",
            sku: "SPK-A",
            stockItemId: 1,
          },
        ]);
      } else {
        expect(group?.result).toEqual({
          day: SAT,
          kind: "short",
          missing: 5 - cableQty,
          resourceId: 3,
          resourceKind: "item",
        });
      }
    }
  });

  it("backtracks past a failed first pool choice and distinguishes incompatible from short", () => {
    const catalog = twoSpeakerCatalog(2, { cablesA: 4, cablesB: 2 });
    const groups = planForecastGroups({
      allocations: [],
      bookings: [stockPlanBooking(1, 1)],
      catalog,
      displayDays: [SAT],
      today: THU,
    });
    expect(groups[0]?.result).toEqual({
      kind: "suggested",
      picks: [
        { listingAttendeeId: 1, quantity: 1, stockItemId: 2 },
        { listingAttendeeId: 1, quantity: 2, stockItemId: 3 },
      ],
    });
    expect(groups[0]?.notes).toContainEqual({
      blockingListingAttendeeId: null,
      blockingSku: "CBL-01",
      listingAttendeeId: 1,
      reason: "accessory_shortage",
      sku: "SPK-A",
      stockItemId: 1,
    });

    // Neither speaker fits (1 Red, 1 Blue), so no single resource deficit explains both.
    const incompatCatalog: PlanCatalog = {
      itemLinks: [],
      items: [
        stockDemandItem(1, { name: "SPK-A", poolId: 10, sku: "SPK-A" }),
        stockDemandItem(2, { name: "SPK-B", poolId: 10, sku: "SPK-B" }),
        stockDemandItem(3, {
          name: "Red Cable",
          quantity: 1,
          sku: "RED",
          trackingMode: "bulk",
        }),
        stockDemandItem(4, {
          name: "Blue Cable",
          quantity: 1,
          sku: "BLU",
          trackingMode: "bulk",
        }),
      ],
      kitLinks: [
        stockKitLink(1, 3, { quantityRequired: 2 }),
        stockKitLink(2, 4, { quantityRequired: 2 }),
      ],
      poolLinks: [{ listingId: 1, poolId: 10, quantityRequired: 1 }],
    };
    const incompat = planForecastGroups({
      allocations: [],
      bookings: [stockPlanBooking(1, 1)],
      catalog: incompatCatalog,
      displayDays: [SAT],
      today: THU,
    });
    expect(incompat[0]?.result).toEqual({ kind: "incompatible" });
  });

  it("enforces exact node budget limits across sibling branches", () => {
    const search = (nodeBudget: number) =>
      planForecastGroups({
        allocations: [],
        bookings: [stockPlanBooking(1, 1)],
        catalog: twoSpeakerCatalog(2, { cablesA: 4, cablesB: 2 }),
        displayDays: [SAT],
        nodeBudget,
        today: THU,
      })[0]?.result;

    // One slot, two members, three quantities (A1, A0, B1) and two checks.
    for (const budget of [3, 4, 5, 6, 7]) {
      expect(search(budget)).toEqual({ kind: "not_verified" });
    }
    expect(search(8)).toEqual({
      kind: "suggested",
      picks: [
        { listingAttendeeId: 1, quantity: 1, stockItemId: 2 },
        { listingAttendeeId: 1, quantity: 2, stockItemId: 3 },
      ],
    });
  });

  it("handles multi-day groups, bulk pool members, tie-breakers, manual holds, and fixed commitments", () => {
    const catalog = twoSpeakerCatalog(5);
    // Order 1 spans Sat+Sun; Order 2 is Sun-only (outside displayDays=[SAT]).
    const multiDay = planForecastGroups({
      allocations: [],
      bookings: [
        stockPlanBooking(1, 1, JUNE_WEEKEND),
        stockPlanBooking(2, 2, JUNE_SUN),
      ],
      catalog,
      displayDays: [SAT],
      today: THU,
    });
    expect(multiDay).toHaveLength(1);
    expect(multiDay[0]?.bookingIds).toEqual([1, 2]);
    expect(multiDay[0]?.dates).toEqual([SAT, SUN]);

    // Multi-day cable shortage on Sun only (Sat has enough cables -> leafOverflows skips Sat).
    const sunShort = planForecastGroups({
      allocations: [],
      bookings: [
        stockPlanBooking(1, 1, JUNE_WEEKEND),
        stockPlanBooking(2, 2, JUNE_SUN),
      ],
      catalog: twoSpeakerCatalog(4),
      displayDays: [SAT],
      today: THU,
    });
    expect(sunShort[0]?.result).toEqual({
      day: SUN,
      kind: "short",
      missing: 1,
      resourceId: 3,
      resourceKind: "item",
    });

    // Multi-day pool shortage only on Sun when Order 1 is Fri-only and Order 2+3 overlap Sat+Sun.
    const multiPoolShort = planForecastGroups({
      allocations: [],
      bookings: [
        stockPlanBooking(1, 2, JUNE_WEEKEND),
        stockPlanBooking(2, 1, JUNE_SUN),
      ],
      catalog: {
        ...twoSpeakerCatalog(5),
        holds: [{ firstDay: THU, lastDay: SUN, quantity: 1, stockItemId: 2 }],
      },
      displayDays: [SAT],
      today: THU,
    });
    expect(multiPoolShort[0]?.result).toEqual({
      day: SUN,
      kind: "short",
      missing: 1,
      resourceId: 10,
      resourceKind: "pool",
    });

    // Two disjoint components sorted by lowest booking id, plus bulk pool member + 2 pools on one booking.
    const bulkAndMultiPool: PlanCatalog = {
      itemLinks: [],
      items: [
        stockDemandItem(1, {
          name: "Bulk Mic",
          poolId: 10,
          quantity: 4,
          sku: "MIC-B",
          trackingMode: "bulk",
        }),
        stockDemandItem(2, { name: "Stand A", poolId: 11, sku: "STD-A" }),
        stockDemandItem(3, { name: "Stand B", poolId: 11, sku: "STD-B" }),
        stockDemandItem(4, { name: "Lamp A", poolId: 12, sku: "LMP-A" }),
        stockDemandItem(5, { name: "Lamp B", poolId: 12, sku: "LMP-B" }),
      ],
      kitLinks: [],
      poolLinks: [
        { listingId: 1, poolId: 10, quantityRequired: 2 },
        { listingId: 1, poolId: 12, quantityRequired: 1 },
        { listingId: 1, poolId: 11, quantityRequired: 1 },
        { listingId: 2, poolId: 11, quantityRequired: 1 },
      ],
    };
    const grouped = planForecastGroups({
      allocations: [],
      bookings: [
        stockPlanBooking(10, 1, JUNE_SAT),
        stockPlanBooking(20, 2, JUNE_SAT),
        stockPlanBooking(5, 2, JUNE_FRI),
      ],
      catalog: bulkAndMultiPool,
      displayDays: [FRI, SAT],
      today: THU,
    });
    expect(grouped.map((g) => g.bookingIds)).toEqual([[5], [10, 20]]);
    expect(grouped[1]?.result.kind).toBe("suggested");

    // Existing commitment fixed: Alice holds SPK-B and 1 cable -> only proposes 2 remaining cables.
    const fixedAllocs: readonly PlanAllocation[] = [
      {
        listingAttendeeId: 1,
        quantity: 1,
        status: "reserved",
        stockItemId: 2,
        window: JUNE_SAT,
      },
      {
        listingAttendeeId: 1,
        quantity: 1,
        status: "reserved",
        stockItemId: 3,
        window: JUNE_SAT,
      },
    ];
    expect(
      planForecastGroups({
        allocations: fixedAllocs,
        bookings: [stockPlanBooking(1, 1)],
        catalog: twoSpeakerCatalog(5, { spkBStatus: "reserved" }),
        displayDays: [SAT],
        today: THU,
      })[0]?.result,
    ).toEqual({
      kind: "suggested",
      picks: [{ listingAttendeeId: 1, quantity: 2, stockItemId: 3 }],
    });
  });

  it("explains manual holds, out-of-service items, fixed claims, and renders every plan state in HTML", () => {
    const richCatalog: PlanCatalog = {
      holds: [{ firstDay: THU, lastDay: SAT, quantity: 1, stockItemId: 2 }],
      itemLinks: [],
      items: [
        stockDemandItem(1, {
          name: "Broken Spk",
          poolId: 10,
          sku: "SPK-BAD",
          status: "maintenance",
        }),
        stockDemandItem(2, {
          name: "Held Spk",
          poolId: 10,
          sku: "SPK-HOLD",
        }),
        stockDemandItem(3, {
          name: "Fixed Spk",
          poolId: 10,
          sku: "SPK-FIX",
          status: "reserved",
        }),
        stockDemandItem(4, { name: "Good Spk", poolId: 10, sku: "SPK-OK" }),
        stockDemandItem(5, { name: "Spare Spk", poolId: 10, sku: "SPK-FREE" }),
      ],
      kitLinks: [],
      poolLinks: [{ listingId: 1, poolId: 10, quantityRequired: 1 }],
    };
    const groups = planForecastGroups({
      allocations: [
        {
          listingAttendeeId: 99,
          quantity: 1,
          status: "reserved",
          stockItemId: 3,
          window: JUNE_SAT,
        },
      ],
      bookings: [stockPlanBooking(1, 1)],
      catalog: richCatalog,
      displayDays: [SAT],
      today: THU,
    });
    expect(groups[0]?.result).toEqual({
      kind: "suggested",
      picks: [{ listingAttendeeId: 1, quantity: 1, stockItemId: 4 }],
    });
    expect(groups[0]?.notes).toEqual([
      {
        blockingListingAttendeeId: null,
        blockingSku: null,
        listingAttendeeId: 1,
        reason: "out_of_service",
        sku: "SPK-BAD",
        stockItemId: 1,
      },
      {
        blockingListingAttendeeId: null,
        blockingSku: null,
        listingAttendeeId: 1,
        reason: "manual_hold",
        sku: "SPK-HOLD",
        stockItemId: 2,
      },
      {
        blockingListingAttendeeId: 99,
        blockingSku: null,
        listingAttendeeId: 1,
        reason: "claimed_by_order",
        sku: "SPK-FIX",
        stockItemId: 3,
      },
    ]);

    // Pure ForecastPlanGroupsSection renders every status and note variant.
    const meta = {
      bookingsById: new Map([
        [
          1,
          {
            attendeeId: 10,
            attendeeName: "Alice",
            listingName: "PA Hire",
            window: JUNE_SAT,
          },
        ],
        [
          99,
          {
            attendeeId: 99,
            attendeeName: "Bob",
            listingName: "Other Hire",
            window: JUNE_SAT,
          },
        ],
      ]),
      itemsById: new Map([
        [4, { name: "Good Spk", sku: "SPK-OK" }],
        [3, { name: "Cables", sku: "CBL-01" }],
      ]),
      poolsById: new Map([[10, "Speakers"]]),
    };
    const html = String(
      ForecastPlanGroupsSection({
        approveKeys: new Map(),
        from: SAT,
        groups: [
          {
            ...groups[0]!,
            notes: [
              ...groups[0]!.notes,
              {
                blockingListingAttendeeId: null,
                blockingSku: "CBL-01",
                listingAttendeeId: 1,
                reason: "accessory_shortage",
                sku: "SPK-ACC",
                stockItemId: 6,
              },
            ],
          },
          {
            bookingIds: [1],
            dates: [SAT],
            groupId: "plan-pool-short",
            notes: [],
            result: {
              day: SAT,
              kind: "short",
              missing: 1,
              resourceId: 10,
              resourceKind: "pool",
            },
            review: null,
          },
          {
            bookingIds: [1],
            dates: [SAT],
            groupId: "plan-incompat",
            notes: [],
            result: { kind: "incompatible" },
            review: null,
          },
          {
            bookingIds: [1],
            dates: [SAT],
            groupId: "plan-unverified",
            notes: [],
            result: { kind: "not_verified" },
            review: null,
          },
        ],
        meta,
        returnTo: "/admin/stock/forecast",
        to: SAT,
      }),
    );
    expect(html).toContain(t("stock.plan.incompatible_summary"));
    expect(html).toContain(t("stock.plan.not_verified_summary"));
    expect(html).toContain("Speakers");
    expect(html).toContain("SPK-BAD");
    expect(html).toContain("SPK-HOLD");
    expect(html).toContain("SPK-ACC");
    expect(html).toContain("CBL-01");
  });
});
