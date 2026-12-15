import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { AllocationCoreFields } from "#shared/stock/allocations.ts";
import { computeStockForecast } from "#shared/stock/forecast.ts";
import { stockKitLink } from "#test/shared/stock/stock-measure-fixtures.ts";
import { testDate } from "#test-utils/dates.ts";

type ForecastInput = Parameters<typeof computeStockForecast>[0];
type ForecastBooking = ForecastInput["bookings"][number];
type ForecastItem = ForecastInput["items"][number];

const today = testDate("2026-06-12");
const sat = testDate("2026-06-13");
const sun = testDate("2026-06-14");
const thursday = { endDay: today, startDay: testDate("2026-06-11") };

const booking = (
  attendeeId: number,
  attendeeName: string,
  listingAttendeeId: number,
  overrides: Partial<ForecastBooking> = {},
): ForecastBooking => ({
  attendeeId,
  attendeeName,
  listingAttendeeId,
  listingId: 1,
  listingName: "Bell Tent",
  quantity: 1,
  refunded: false,
  window: { endDay: sun, startDay: sat },
  ...overrides,
});

const allocation = (
  listingAttendeeId: number,
  stockItemId: number,
  status: AllocationCoreFields["status"],
  quantity = 1,
): AllocationCoreFields => ({
  listingAttendeeId,
  quantity,
  status,
  stockItemId,
});

const item = (
  id: number,
  name: string,
  sku: string,
  overrides: Partial<ForecastItem>,
): ForecastItem => ({
  id,
  name,
  poolId: null,
  quantity: 1,
  sku,
  status: "available",
  trackingMode: "unit",
  ...overrides,
});

const itemLink = (
  listingId: number,
  stockItemId: number,
  quantityRequired = 1,
) => ({ listingId, quantityRequired, stockItemId });

const unassigned = (
  attendeeId: number,
  attendeeName: string,
  listingAttendeeId: number,
  listingName: string,
  unassignedCount: number,
) => ({
  attendeeId,
  attendeeName,
  listingAttendeeId,
  listingName,
  unassignedCount,
});

const paHire = { listingId: 10, listingName: "PA Hire" };
const paBooking = booking(10, "Alice Full", 201, paHire);

describe("stock forecast pure rules", () => {
  it("counts each booking once across days and keeps stock held after a refund", () => {
    const forecast = computeStockForecast({
      allocations: [
        allocation(101, 10, "reserved"),
        allocation(102, 12, "reserved"),
        allocation(103, 20, "reserved", 5),
        allocation(104, 11, "checked_out"),
        allocation(105, 20, "reserved", 2),
      ],
      bookings: [
        booking(1, "Alice", 101, {
          quantity: 2,
          window: { endDay: testDate("2026-06-15"), startDay: sat },
        }),
        booking(2, "Bob", 102),
        booking(3, "Carol", 103, { refunded: true }),
        booking(4, "Late Dave", 104, { window: thursday }),
        booking(5, "Undated Eve", 105, {
          listingId: 2,
          listingName: "Open Voucher",
          window: null,
        }),
      ],
      days: [today, sat, sun],
      itemLinks: [itemLink(1, 20, 5)],
      items: [
        item(10, "Tent 1", "TENT-01", { poolId: 1, status: "reserved" }),
        item(11, "Tent 2", "TENT-02", { poolId: 1, status: "checked_out" }),
        item(12, "Tent 3", "TENT-03", { poolId: 1, status: "maintenance" }),
        item(13, "Tent 4", "TENT-04", { poolId: 1, status: "retired" }),
        item(20, "Folding Chairs", "CHAIR-FOLD", {
          quantity: 20,
          trackingMode: "bulk",
        }),
        item(21, "Chair Bags", "CHAIR-BAG", {
          quantity: 10,
          trackingMode: "bulk",
        }),
      ],
      kitLinks: [stockKitLink(20, 21)],
      poolLinks: [{ listingId: 1, poolId: 1, quantityRequired: 1 }],
      pools: [{ id: 1, name: "3m Bell Tent" }],
      today,
    });

    expect(forecast.alertCount).toBe(3);
    expect(forecast.outOfServiceItems).toBe(1);
    expect(forecast.undatedActiveAllocations).toBe(1);
    expect(forecast.shortageDays).toBe(2);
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
        allocated: 1,
        id: 1,
        kind: "pool",
        name: "3m Bell Tent",
        needed: 3,
        outOfService: 1,
        shortage: 2,
        sku: null,
        spare: 0,
        unassigned: 2,
        usableSupply: 1,
      },
      {
        allocated: 5,
        id: 20,
        kind: "item",
        name: "Folding Chairs",
        needed: 20,
        outOfService: 0,
        shortage: 2,
        sku: "CHAIR-FOLD",
        spare: 0,
        unassigned: 15,
        usableSupply: 18,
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
    ]);
    const alice = unassigned(1, "Alice", 101, "Bell Tent", 21);
    expect(saturday?.unassignedBookings).toEqual([
      alice,
      unassigned(2, "Bob", 102, "Bell Tent", 11),
    ]);
    expect(sunday?.alerts).toEqual([]);
    expect(sunday?.resources[0]?.shortage).toBe(1);
    expect(sunday?.resources[1]).toMatchObject({
      needed: 10,
      shortage: 0,
      sku: "CHAIR-FOLD",
      spare: 8,
      usableSupply: 18,
    });
    expect(sunday?.unassignedBookings).toEqual([alice]);
  });

  it("multiplies pool and kit link quantities and ignores zero-quantity or empty refunded bookings", () => {
    const forecast = computeStockForecast({
      allocations: [],
      bookings: [
        booking(20, "Multi Guest", 301, { quantity: 2 }),
        booking(21, "Zero Guest", 302, { quantity: 0 }),
        booking(22, "Refunded Empty", 303, { refunded: true }),
      ],
      days: [sat],
      itemLinks: [itemLink(1, 30, 2)],
      items: [
        item(30, "Stage Deck", "DECK-1", {
          quantity: 10,
          trackingMode: "bulk",
        }),
        item(31, "Deck Clamp", "CLAMP-1", {
          quantity: 12,
          trackingMode: "bulk",
        }),
        item(32, "Pole 1", "POLE-1", { poolId: 3 }),
      ],
      kitLinks: [stockKitLink(30, 31, { quantityRequired: 3 })],
      poolLinks: [{ listingId: 1, poolId: 3, quantityRequired: 2 }],
      pools: [{ id: 3, name: "Stage Poles" }],
      today,
    });
    expect(forecast.alertCount).toBe(0);
    expect(forecast.days[0]?.resources).toEqual([
      {
        allocated: 0,
        id: 3,
        kind: "pool",
        name: "Stage Poles",
        needed: 4,
        outOfService: 0,
        shortage: 3,
        sku: null,
        spare: 0,
        unassigned: 4,
        usableSupply: 1,
      },
      {
        allocated: 0,
        id: 30,
        kind: "item",
        name: "Stage Deck",
        needed: 4,
        outOfService: 0,
        shortage: 0,
        sku: "DECK-1",
        spare: 6,
        unassigned: 4,
        usableSupply: 10,
      },
      {
        allocated: 0,
        id: 31,
        kind: "item",
        name: "Deck Clamp",
        needed: 12,
        outOfService: 0,
        shortage: 0,
        sku: "CLAMP-1",
        spare: 0,
        unassigned: 12,
        usableSupply: 12,
      },
    ]);
  });

  it("reports empty pools and broken items but skips missing links", () => {
    const forecast = computeStockForecast({
      allocations: [
        allocation(201, 50, "checked_out"),
        allocation(201, 997, "reserved"),
        allocation(202, 997, "checked_out"),
        allocation(999, 50, "checked_out"),
      ],
      bookings: [
        paBooking,
        booking(11, "Late Missing Item", 202, { ...paHire, window: thursday }),
        booking(12, "Unlinked Listing Guest", 203, { listingId: 99 }),
        booking(13, "Single Pool Guest", 204, {
          listingId: 11,
          listingName: "Solo Pool Listing",
        }),
      ],
      days: [today, sat, sun],
      itemLinks: [itemLink(10, 50), itemLink(10, 51), itemLink(10, 999)],
      items: [
        item(50, "Active PA", "PA-01", { status: "checked_out" }),
        item(51, "Broken Sub", "SUB-01", { status: "maintenance" }),
        item(52, "Solo Mic", "MIC-01", { poolId: 8 }),
      ],
      kitLinks: [stockKitLink(50, 998)],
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
    const [friday, saturday] = forecast.days;
    expect(forecast.outOfServiceItems).toBe(1);
    expect(forecast.shortageDays).toBe(1);
    expect(friday?.alerts).toEqual([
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
      saturday?.resources.map((r) => [r.name, r.usableSupply, r.shortage]),
    ).toEqual([
      ["Solo Pool", 1, 0],
      ["Empty Pool", 0, 1],
      ["Active PA", 1, 0],
      ["Broken Sub", 0, 1],
    ]);
    expect(saturday?.unassignedBookings).toEqual([
      unassigned(10, "Alice Full", 201, "PA Hire", 2),
      unassigned(13, "Single Pool Guest", 204, "Solo Pool Listing", 1),
    ]);
  });

  it("omits a fully assigned booking from the count and the daily list", () => {
    const fullyAssigned = computeStockForecast({
      allocations: [allocation(201, 50, "reserved")],
      bookings: [paBooking],
      days: [sat],
      itemLinks: [itemLink(10, 50)],
      items: [item(50, "Active PA", "PA-01", { status: "available" })],
      kitLinks: [],
      poolLinks: [],
      pools: [],
      today,
    });
    expect(fullyAssigned.bookingsNeedingStock).toBe(0);
    expect(fullyAssigned.days[0]?.unassignedBookings).toEqual([]);
  });

  it("anchors overdue alerts once on future ranges, skips past ranges, and avoids false alarms for today's hires", () => {
    const base = {
      allocations: [
        allocation(401, 60, "checked_out"),
        allocation(402, 61, "checked_out"),
      ],
      bookings: [
        booking(30, "Overdue Sue", 401, { window: thursday }),
        booking(31, "Today Tom", 402, {
          window: { endDay: sat, startDay: today },
        }),
      ],
      itemLinks: [],
      items: [
        item(60, "Tent A", "TA-1", { poolId: 1, status: "checked_out" }),
        item(61, "Tent B", "TB-1", { poolId: 1, status: "checked_out" }),
      ],
      kitLinks: [],
      poolLinks: [{ listingId: 1, poolId: 1, quantityRequired: 1 }],
      pools: [{ id: 1, name: "Tents" }],
      today,
    };
    const weekend = computeStockForecast({ ...base, days: [sat, sun] });
    expect(weekend.alertCount).toBe(1);
    expect(
      weekend.days[0]?.alerts.map((a) => [a.attendeeName, a.kind]),
    ).toEqual([["Overdue Sue", "overdue_return"]]);
    expect(weekend.days[1]?.alerts).toEqual([]);

    const past = computeStockForecast({
      ...base,
      days: [testDate("2026-06-11")],
    });
    expect(past.alertCount).toBe(0);
    expect(past.days[0]?.resources[0]?.usableSupply).toBe(2);
  });

  it("credits direct member links without double-counting, expands shared pool kits, and avoids false shortages on broken refunded stock", () => {
    const forecast = computeStockForecast({
      allocations: [
        allocation(501, 70, "reserved", 3),
        allocation(502, 72, "reserved"),
      ],
      bookings: [
        booking(40, "Combo Buyer", 501, { listingId: 50 }),
        booking(41, "Refunded Broken", 502, { listingId: 50, refunded: true }),
      ],
      days: [sat],
      itemLinks: [itemLink(50, 70, 2)],
      items: [
        item(70, "Pro Deck", "DECK-PRO", {
          poolId: 10,
          quantity: 4,
          trackingMode: "bulk",
        }),
        item(71, "Std Deck", "DECK-STD", {
          poolId: 10,
          quantity: 2,
          trackingMode: "bulk",
        }),
        item(72, "Broken Deck", "DECK-BAD", {
          poolId: 10,
          status: "maintenance",
        }),
        item(73, "Shared Clamp", "CLAMP-ALL", {
          quantity: 10,
          trackingMode: "bulk",
        }),
        item(74, "Only Pro Cover", "COVER-PRO", {
          quantity: 10,
          trackingMode: "bulk",
        }),
      ],
      kitLinks: [
        stockKitLink(70, 73, { quantityRequired: 4 }),
        stockKitLink(71, 73, { quantityRequired: 2 }),
        stockKitLink(70, 74, { quantityRequired: 1 }),
      ],
      poolLinks: [{ listingId: 50, poolId: 10, quantityRequired: 1 }],
      pools: [{ id: 10, name: "Stage Decks" }],
      today,
    });
    const resources = forecast.days[0]?.resources ?? [];
    expect(
      resources.map((r) => [r.kind, r.id, r.needed, r.allocated, r.unassigned]),
    ).toEqual([
      ["pool", 10, 1, 1, 0],
      ["item", 70, 2, 2, 0],
      ["item", 73, 10, 0, 10],
      ["item", 74, 2, 0, 2],
    ]);
    expect(forecast.days[0]?.alerts.map((a) => a.kind)).toEqual([
      "refunded_with_stock",
      "out_of_service_assigned",
    ]);
  });

  it("takes the larger of an explicit listing link and a shared pool kit accessory and partitions unassigned direct pool-member demand", () => {
    const forecast = computeStockForecast({
      allocations: [],
      bookings: [
        booking(42, "Sound Buyer", 503, { listingId: 51 }),
        booking(43, "Direct Speaker Buyer", 504, { listingId: 52 }),
      ],
      days: [sat],
      itemLinks: [itemLink(51, 82, 2), itemLink(52, 80, 1)],
      items: [
        item(80, "Speaker A", "SPK-A", { poolId: 11 }),
        item(81, "Speaker B", "SPK-B", { poolId: 11 }),
        item(82, "Power Lead", "PWR-1", { quantity: 10, trackingMode: "bulk" }),
      ],
      kitLinks: [
        stockKitLink(80, 82, { quantityRequired: 2 }),
        stockKitLink(81, 82, { quantityRequired: 2 }),
      ],
      poolLinks: [{ listingId: 51, poolId: 11, quantityRequired: 1 }],
      pools: [{ id: 11, name: "Speakers" }],
      today,
    });
    expect(
      forecast.days[0]?.resources.map((r) => [
        r.kind,
        r.id,
        r.needed,
        r.usableSupply,
      ]),
    ).toEqual([
      ["pool", 11, 1, 1],
      ["item", 80, 1, 1],
      ["item", 82, 4, 10],
    ]);
  });
});
