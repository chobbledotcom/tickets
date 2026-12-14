/** Pure unit tests for future-day stock forecast computation. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { computeStockForecast } from "#shared/stock/forecast.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

const day = (text: string) => parseDateStringOrThrow(text, "test day");

describe("stock forecast pure rules", () => {
  it("computes pool and standalone shortages with zero double-counting and raises alerts", () => {
    const forecast = computeStockForecast({
      allocations: [
        // Alice has TENT-01 reserved for Sat (pool 1) -> counts once (max(2, 1) = 2, 1 unassigned).
        {
          listingAttendeeId: 101,
          quantity: 1,
          status: "reserved",
          stockItemId: 10,
        },
        // Bob has TENT-03 (currently in maintenance!) reserved for Sat -> out_of_service_assigned alert!
        {
          listingAttendeeId: 102,
          quantity: 1,
          status: "reserved",
          stockItemId: 12,
        },
        // Refunded booking still holding 5 chairs on Sat -> refunded_with_stock alert!
        {
          listingAttendeeId: 103,
          quantity: 5,
          status: "reserved",
          stockItemId: 20,
        },
        // Late return from Thursday still checked_out -> overdue_return alert on Fri & Sat!
        {
          listingAttendeeId: 104,
          quantity: 1,
          status: "checked_out",
          stockItemId: 11,
        },
        // Undated booking holding 2 chairs -> counted in undatedActiveAllocations only.
        {
          listingAttendeeId: 105,
          quantity: 2,
          status: "reserved",
          stockItemId: 20,
        },
      ],
      bookings: [
        // Alice: Sat-Sun daily booking for 2 Bell Tents (pool 1) + 10 chairs (item 20) + 10 pegs (kit accessory 21).
        {
          attendeeId: 1,
          attendeeName: "Alice",
          listingAttendeeId: 101,
          listingId: 1,
          listingName: "Bell Tent",
          quantity: 2,
          refunded: false,
          window: { endDay: day("2026-06-15"), startDay: day("2026-06-13") },
        },
        // Bob: Sat single-day booking for 1 Bell Tent.
        {
          attendeeId: 2,
          attendeeName: "Bob",
          listingAttendeeId: 102,
          listingId: 1,
          listingName: "Bell Tent",
          quantity: 1,
          refunded: false,
          window: { endDay: day("2026-06-14"), startDay: day("2026-06-13") },
        },
        // Carol: Refunded booking on Sat.
        {
          attendeeId: 3,
          attendeeName: "Carol",
          listingAttendeeId: 103,
          listingId: 1,
          listingName: "Bell Tent",
          quantity: 1,
          refunded: true,
          window: { endDay: day("2026-06-14"), startDay: day("2026-06-13") },
        },
        // Late return from Thursday.
        {
          attendeeId: 4,
          attendeeName: "Late Dave",
          listingAttendeeId: 104,
          listingId: 1,
          listingName: "Bell Tent",
          quantity: 1,
          refunded: false,
          window: { endDay: day("2026-06-12"), startDay: day("2026-06-11") },
        },
        // Undated booking.
        {
          attendeeId: 5,
          attendeeName: "Undated Eve",
          listingAttendeeId: 105,
          listingId: 2,
          listingName: "Open Voucher",
          quantity: 1,
          refunded: false,
          window: null,
        },
      ],
      days: [day("2026-06-12"), day("2026-06-13"), day("2026-06-14")],
      itemLinks: [{ listingId: 1, quantityRequired: 5, stockItemId: 20 }],
      items: [
        {
          id: 10,
          name: "Tent 1",
          poolId: 1,
          quantity: 1,
          sku: "TENT-01",
          status: "reserved",
          trackingMode: "unit",
        },
        {
          id: 11,
          name: "Tent 2",
          poolId: 1,
          quantity: 1,
          sku: "TENT-02",
          status: "checked_out",
          trackingMode: "unit",
        },
        {
          id: 12,
          name: "Tent 3",
          poolId: 1,
          quantity: 1,
          sku: "TENT-03",
          status: "maintenance",
          trackingMode: "unit",
        },
        {
          id: 13,
          name: "Tent 4",
          poolId: 1,
          quantity: 1,
          sku: "TENT-04",
          status: "retired",
          trackingMode: "unit",
        },
        {
          id: 20,
          name: "Folding Chairs",
          poolId: null,
          quantity: 20,
          sku: "CHAIR-FOLD",
          status: "available",
          trackingMode: "bulk",
        },
        {
          id: 21,
          name: "Chair Bags",
          poolId: null,
          quantity: 10,
          sku: "CHAIR-BAG",
          status: "available",
          trackingMode: "bulk",
        },
      ],
      kitLinks: [
        {
          accessoryItemId: 21,
          packedInsideParent: false,
          parentItemId: 20,
          quantityRequired: 1,
          requiredInKit: true,
        },
      ],
      poolLinks: [{ listingId: 1, poolId: 1, quantityRequired: 1 }],
      pools: [{ id: 1, name: "3m Bell Tent" }],
      today: day("2026-06-12"),
    });

    // Supply for Pool 1: TENT-01 (reserved) + TENT-02 (checked_out) = 2 usable; TENT-03 (maintenance) = 1 out of service; TENT-04 (retired) excluded.
    expect(forecast.outOfServiceItems).toBe(1);
    expect(forecast.undatedActiveAllocations).toBe(1);
    // Saturday is short on Pool 1 (needed 3 vs usable 2) and Chair Bags (needed 15 vs usable 10); Sunday has Alice (needed 2 vs usable 2 -> ready!).
    expect(forecast.shortageDays).toBe(1);
    // Alice (101) and Bob (102) need stock (Alice across Sat+Sun counted once!).
    expect(forecast.bookingsNeedingStock).toBe(2);

    const [friday, saturday, sunday] = forecast.days;
    expect(friday?.resources).toEqual([]);
    expect(friday?.alerts).toEqual([
      {
        attendeeId: 4,
        attendeeName: "Late Dave",
        kind: "overdue_return",
        listingAttendeeId: 104,
        sku: "TENT-02",
        stockItemId: 11,
      },
    ]);

    expect(saturday?.resources).toEqual([
      {
        allocated: 2,
        id: 1,
        kind: "pool",
        name: "3m Bell Tent",
        needed: 3,
        outOfService: 1,
        shortage: 1,
        sku: null,
        spare: 0,
        unassigned: 1,
        usableSupply: 2,
      },
      {
        allocated: 5,
        id: 20,
        kind: "item",
        name: "Folding Chairs",
        needed: 20,
        outOfService: 0,
        shortage: 0,
        sku: "CHAIR-FOLD",
        spare: 0,
        unassigned: 15,
        usableSupply: 20,
      },
      {
        allocated: 0,
        id: 21,
        kind: "item",
        name: "Chair Bags",
        needed: 15,
        outOfService: 0,
        shortage: 5,
        sku: "CHAIR-BAG",
        spare: 0,
        unassigned: 15,
        usableSupply: 10,
      },
    ]);
    expect(saturday?.alerts.map((alert) => alert.kind)).toEqual([
      "out_of_service_assigned",
      "refunded_with_stock",
      "overdue_return",
    ]);
    expect(saturday?.unassignedBookings).toEqual([
      {
        attendeeId: 1,
        attendeeName: "Alice",
        listingAttendeeId: 101,
        listingName: "Bell Tent",
        unassignedCount: 21,
      },
      {
        attendeeId: 2,
        attendeeName: "Bob",
        listingAttendeeId: 102,
        listingName: "Bell Tent",
        unassignedCount: 10,
      },
    ]);
    expect(sunday?.alerts).toEqual([]);
    expect(sunday?.resources[0]?.shortage).toBe(0);
  });

  it("handles empty pools, standalone out-of-service items, single-resource bookings, and dangling references", () => {
    const today = day("2026-06-12");
    const sat = day("2026-06-13");
    const sun = day("2026-06-14");
    const alice = {
      attendeeId: 10,
      attendeeName: "Alice Full",
      listingAttendeeId: 201,
      listingId: 10,
      listingName: "PA Hire",
      quantity: 1,
      refunded: false,
      window: { endDay: sun, startDay: sat },
    };
    const pa = {
      id: 50,
      name: "Active PA",
      poolId: null,
      quantity: 1,
      sku: "PA-01",
      status: "checked_out" as const,
      trackingMode: "unit" as const,
    };
    const forecast = computeStockForecast({
      allocations: [
        {
          listingAttendeeId: 201,
          quantity: 1,
          status: "checked_out",
          stockItemId: 50,
        },
        {
          listingAttendeeId: 201,
          quantity: 1,
          status: "reserved",
          stockItemId: 997,
        },
        {
          listingAttendeeId: 202,
          quantity: 1,
          status: "checked_out",
          stockItemId: 997,
        },
        {
          listingAttendeeId: 999,
          quantity: 1,
          status: "checked_out",
          stockItemId: 50,
        },
      ],
      bookings: [
        alice,
        {
          ...alice,
          attendeeId: 11,
          attendeeName: "Late Missing Item",
          listingAttendeeId: 202,
          window: { endDay: today, startDay: day("2026-06-11") },
        },
        {
          ...alice,
          attendeeId: 12,
          attendeeName: "Unlinked Listing Guest",
          listingAttendeeId: 203,
          listingId: 99,
        },
        {
          ...alice,
          attendeeId: 13,
          attendeeName: "Single Pool Guest",
          listingAttendeeId: 204,
          listingId: 11,
          listingName: "Solo Pool Listing",
        },
      ],
      days: [today, sat, sun],
      itemLinks: [
        { listingId: 10, quantityRequired: 1, stockItemId: 50 },
        { listingId: 10, quantityRequired: 1, stockItemId: 51 },
        { listingId: 10, quantityRequired: 1, stockItemId: 999 },
      ],
      items: [
        pa,
        {
          ...pa,
          id: 51,
          name: "Broken Sub",
          sku: "SUB-01",
          status: "maintenance",
        },
        {
          ...pa,
          id: 52,
          name: "Solo Mic",
          poolId: 8,
          sku: "MIC-01",
          status: "available",
        },
      ],
      kitLinks: [
        {
          accessoryItemId: 998,
          packedInsideParent: false,
          parentItemId: 50,
          quantityRequired: 1,
          requiredInKit: true,
        },
      ],
      poolLinks: [
        { listingId: 10, poolId: 9, quantityRequired: 1 },
        { listingId: 11, poolId: 8, quantityRequired: 1 },
      ],
      pools: [
        { id: 8, name: "Solo Pool" },
        { id: 9, name: "Empty Pool" },
      ],
      today,
    });
    expect(forecast.outOfServiceItems).toBe(1);
    expect(forecast.shortageDays).toBe(1);
    expect(forecast.days[0]?.alerts).toEqual([
      {
        attendeeId: 11,
        attendeeName: "Late Missing Item",
        kind: "overdue_return",
        listingAttendeeId: 202,
        sku: null,
        stockItemId: null,
      },
    ]);
    expect(
      forecast.days[1]?.resources.map((r) => [
        r.name,
        r.usableSupply,
        r.shortage,
      ]),
    ).toEqual([
      ["Solo Pool", 1, 0],
      ["Empty Pool", 0, 1],
      ["Active PA", 1, 0],
      ["Broken Sub", 0, 1],
    ]);
    expect(forecast.days[1]?.unassignedBookings).toEqual([
      {
        attendeeId: 10,
        attendeeName: "Alice Full",
        listingAttendeeId: 201,
        listingName: "PA Hire",
        unassignedCount: 2,
      },
      {
        attendeeId: 13,
        attendeeName: "Single Pool Guest",
        listingAttendeeId: 204,
        listingName: "Solo Pool Listing",
        unassignedCount: 1,
      },
    ]);
    const fullyAssigned = computeStockForecast({
      allocations: [
        {
          listingAttendeeId: 201,
          quantity: 1,
          status: "reserved",
          stockItemId: 50,
        },
      ],
      bookings: [alice],
      days: [sat],
      itemLinks: [{ listingId: 10, quantityRequired: 1, stockItemId: 50 }],
      items: [{ ...pa, status: "available" }],
      kitLinks: [],
      poolLinks: [],
      pools: [],
      today,
    });
    expect(fullyAssigned.bookingsNeedingStock).toBe(0);
    expect(fullyAssigned.days[0]?.unassignedBookings).toEqual([]);
  });
});
