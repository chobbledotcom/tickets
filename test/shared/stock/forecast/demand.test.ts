import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { MAX_TRANSITION_TARGETS } from "#shared/stock/allocations/wire.ts";
import { computeStockForecast } from "#shared/stock/forecast/compute.ts";
import {
  bookingRequirementsOf,
  creditableAllocationOf,
  creditBookingAllocationsByItem,
  creditsToResourceMap,
  parseResourceKey,
  partitionPhysicalSupply,
  type StockResourceKey,
} from "#shared/stock/forecast/demand.ts";
import { upcomingWeekendRange } from "#shared/stock/forecast/wire.ts";
import { allocationActions } from "#templates/admin/stock/allocation-actions.tsx";
import { testDate } from "#test-utils/dates.ts";
import {
  stockAllocation,
  stockDemandItem,
  stockForecastBooking,
  stockKitLink,
} from "#test-utils/stock-fixtures.ts";

const SAT = testDate("2026-06-13");
const SUN = testDate("2026-06-14");
const SAT_WIN = { endDay: SUN, startDay: SAT } as const;

describe("physical supply partitioning and forecast invariants", () => {
  it("parses resource keys and conserves pooled supply across direct and pool rows", () => {
    expect(parseResourceKey("pool:7")).toEqual({ id: 7, kind: "pool" });
    expect(parseResourceKey("item:12")).toEqual({ id: 12, kind: "item" });

    const items = [
      stockDemandItem(1, { name: "Tent 1", poolId: 10, sku: "TENT-1" }),
      stockDemandItem(2, { name: "Tent 2", poolId: 10, sku: "TENT-2" }),
      stockDemandItem(3, {
        name: "Chairs",
        poolId: 10,
        quantity: 6,
        sku: "CHAIRS",
        trackingMode: "bulk",
      }),
      stockDemandItem(4, {
        name: "Standalone",
        quantity: 3,
        sku: "SOLO",
        trackingMode: "bulk",
      }),
    ];
    const netCapacityByItem = new Map([
      [1, 1],
      [2, 1],
      [3, 7],
      [4, 3],
    ]);

    // Both pool:10 and item:1/item:3 demanded: physical units partition cleanly with zero double-count.
    const shared = partitionPhysicalSupply({
      allocatedDirectByItem: new Map([[3, 2]]),
      allocatedPoolByItem: new Map([[3, 2]]),
      demandedKeys: new Set<StockResourceKey>([
        "pool:10",
        "item:1",
        "item:3",
        "item:4",
      ]),
      items,
      netCapacityByItem,
      unassignedDirectByItem: new Map([
        [1, 1],
        [3, 4],
      ]),
    });
    expect(shared.get("item:1")).toBe(1);
    expect(shared.get("item:3")).toBe(5); // 2 allocated direct + min(7 - 2 - 2, 4) = 3 unassigned direct
    expect(shared.get("pool:10")).toBe(3); // item 2 (1) + item 3 remainder (2) = 3
    expect(shared.get("item:4")).toBe(3);
    expect(
      (shared.get("item:1") ?? 0) +
        (shared.get("item:3") ?? 0) +
        (shared.get("pool:10") ?? 0),
    ).toBe(9);

    // Omitted capacity yields no row; pool-allocated item with spare capacity and no direct need yields pool-only supply.
    const poolOnly = partitionPhysicalSupply({
      allocatedDirectByItem: new Map(),
      allocatedPoolByItem: new Map([[3, 1]]),
      demandedKeys: new Set<StockResourceKey>(["pool:10", "item:3"]),
      items: [items[1]!, items[2]!],
      netCapacityByItem: new Map([[3, 3]]),
      unassignedDirectByItem: new Map(),
    });
    expect([...poolOnly.entries()]).toEqual([["pool:10", 3]]);

    // Single remaining pool unit stays on the pool row.
    const singlePoolRemainder = partitionPhysicalSupply({
      allocatedDirectByItem: new Map([[3, 1]]),
      allocatedPoolByItem: new Map(),
      demandedKeys: new Set<StockResourceKey>(["pool:10", "item:3"]),
      items: [items[2]!],
      netCapacityByItem: new Map([[3, 2]]),
      unassignedDirectByItem: new Map(),
    });
    expect([...singlePoolRemainder.entries()]).toEqual([
      ["item:3", 1],
      ["pool:10", 1],
    ]);

    // Direct-only (pool not demanded): all pool member capacity stays on item rows.
    const directOnly = partitionPhysicalSupply({
      allocatedDirectByItem: new Map(),
      allocatedPoolByItem: new Map(),
      demandedKeys: new Set<StockResourceKey>(["item:1"]),
      items: [items[0]!],
      netCapacityByItem: new Map([[1, 1]]),
      unassignedDirectByItem: new Map([[1, 1]]),
    });
    expect([...directOnly.entries()]).toEqual([["item:1", 1]]);

    // Zero net capacity produces no supply entry.
    const zero = partitionPhysicalSupply({
      allocatedDirectByItem: new Map(),
      allocatedPoolByItem: new Map(),
      demandedKeys: new Set<StockResourceKey>(["item:1", "pool:10"]),
      items: [items[0]!],
      netCapacityByItem: new Map([[1, 0]]),
      unassignedDirectByItem: new Map(),
    });
    expect(zero.size).toBe(0);
  });

  it("credits direct allocations before pool allocations and splits bulk excess", () => {
    expect(
      creditableAllocationOf(
        { id: 1, poolId: 10, status: "available", trackingMode: "bulk" },
        3,
      ),
    ).toEqual([{ itemId: 1, poolId: 10, quantity: 3 }]);
    expect(
      creditableAllocationOf(
        { id: 1, poolId: 10, status: "maintenance", trackingMode: "bulk" },
        3,
      ),
    ).toEqual([]);

    const expected = new Map<StockResourceKey, number>([
      ["item:1", 2],
      ["item:3", 2],
      ["pool:10", 5],
    ]);
    const credits = creditBookingAllocationsByItem(expected, [
      { itemId: 1, poolId: 10, quantity: 5 },
      { itemId: 2, poolId: 10, quantity: 3 },
      { itemId: 3, poolId: 10, quantity: 2 },
      { itemId: 4, poolId: null, quantity: 3 },
    ]);
    expect(credits).toEqual([
      { itemId: 1, poolId: 10, toDirect: 2, toPool: 3 },
      { itemId: 2, poolId: 10, toDirect: 0, toPool: 3 },
      { itemId: 3, poolId: 10, toDirect: 2, toPool: 0 },
      { itemId: 4, poolId: null, toDirect: 3, toPool: 0 },
    ]);
    expect(creditsToResourceMap(credits)).toEqual(
      new Map<StockResourceKey, number>([
        ["item:1", 2],
        ["item:3", 2],
        ["item:4", 3],
        ["pool:10", 6],
      ]),
    );
    expect(
      creditsToResourceMap([{ itemId: 2, poolId: 10, toDirect: 0, toPool: 3 }]),
    ).toEqual(new Map<StockResourceKey, number>([["pool:10", 3]]));
    expect(
      creditsToResourceMap([{ itemId: 3, poolId: 10, toDirect: 2, toPool: 0 }]),
    ).toEqual(new Map<StockResourceKey, number>([["item:3", 2]]));
    expect(
      creditsToResourceMap([{ itemId: 1, poolId: 10, toDirect: 1, toPool: 1 }]),
    ).toEqual(
      new Map<StockResourceKey, number>([
        ["item:1", 1],
        ["pool:10", 1],
      ]),
    );
  });

  it("computes explicit and shared-pool kit requirements per booking", () => {
    const items = [
      stockDemandItem(1, { name: "Deck A", poolId: 10, sku: "DECK-A" }),
      stockDemandItem(2, { name: "Deck B", poolId: 10, sku: "DECK-B" }),
      stockDemandItem(3, {
        name: "Broken Deck",
        poolId: 10,
        sku: "DECK-X",
        status: "maintenance",
      }),
      stockDemandItem(4, {
        name: "Shared Clamp",
        quantity: 20,
        sku: "CLAMP",
        trackingMode: "bulk",
      }),
      stockDemandItem(5, {
        name: "Deck A Cover",
        quantity: 5,
        sku: "COVER",
        trackingMode: "bulk",
      }),
      stockDemandItem(6, { name: "Light A", poolId: 11, sku: "LIGHT-A" }),
    ];
    const itemMap = new Map(items.map((item) => [item.id, item]));
    const requirements = bookingRequirementsOf(
      {
        itemLinks: [],
        items,
        kitLinks: [
          stockKitLink(1, 4, { quantityRequired: 2 }),
          stockKitLink(2, 4, { quantityRequired: 3 }),
          stockKitLink(1, 5, { quantityRequired: 1 }),
          stockKitLink(1, 999, { quantityRequired: 1 }),
          stockKitLink(6, 4, { quantityRequired: 2 }),
        ],
        poolLinks: [
          { listingId: 1, poolId: 10, quantityRequired: 2 },
          { listingId: 2, poolId: 11, quantityRequired: 1 },
        ],
      },
      itemMap,
    );
    expect(
      requirements({ listingId: 1, quantity: 3, refunded: false }),
    ).toEqual(
      new Map<StockResourceKey, number>([
        ["pool:10", 6],
        ["item:4", 12],
      ]),
    );
    expect(
      requirements({ listingId: 2, quantity: 1, refunded: false }),
    ).toEqual(
      new Map<StockResourceKey, number>([
        ["pool:11", 1],
        ["item:4", 2],
      ]),
    );
    expect(
      requirements({ listingId: 1, quantity: 3, refunded: true }).size,
    ).toBe(0);
    expect(
      requirements({ listingId: 1, quantity: 0, refunded: false }).size,
    ).toBe(0);

    // Committed pool allocations exceeding needed cap exact kit expansion to `needed`.
    expect(
      requirements({
        committedAllocations: [
          { quantity: 2, stockItemId: 1 },
          { quantity: 2, stockItemId: 2 },
        ],
        listingId: 1,
        quantity: 1,
        refunded: false,
      }),
    ).toEqual(
      new Map<StockResourceKey, number>([
        ["pool:10", 2],
        ["item:4", 4],
        ["item:5", 2],
      ]),
    );
  });

  it("never double-counts a shared pool member and surfaces undated alerts in alertCount", () => {
    const forecast = computeStockForecast({
      allocations: [stockAllocation(9, 3)],
      bookings: [
        stockForecastBooking(1, {
          attendeeName: "Alice",
          listingName: "Pool Hire",
          window: SAT_WIN,
        }),
        stockForecastBooking(2, {
          attendeeName: "Bob",
          listingId: 2,
          listingName: "Direct Tent",
          window: SAT_WIN,
        }),
        stockForecastBooking(9, {
          attendeeName: "Undated Guest",
          listingId: 2,
          listingName: "Direct Tent",
          refunded: true,
        }),
      ],
      days: [SAT],
      itemLinks: [{ listingId: 2, quantityRequired: 1, stockItemId: 1 }],
      items: [
        stockDemandItem(1, { name: "Tent 1", poolId: 10, sku: "TENT-1" }),
        stockDemandItem(2, { name: "Tent 2", poolId: 10, sku: "TENT-2" }),
        stockDemandItem(3, {
          name: "Broken Lamp",
          sku: "LAMP-1",
          status: "maintenance",
        }),
      ],
      kitLinks: [],
      poolLinks: [{ listingId: 1, poolId: 10, quantityRequired: 1 }],
      pools: [{ id: 10, name: "Bell Tents" }],
      today: SAT,
    });

    const satDay = forecast.days[0]!;
    const poolRow = satDay.resources.find((r) => r.kind === "pool")!;
    const directRow = satDay.resources.find((r) => r.kind === "item")!;
    expect(directRow.usableSupply).toBe(1);
    expect(poolRow.usableSupply).toBe(1);
    expect(directRow.shortage).toBe(0);
    expect(poolRow.shortage).toBe(0);
    expect(forecast.undatedActiveAllocations).toBe(1);
    expect(forecast.undatedAlerts.map((a) => a.kind)).toEqual([
      "refunded_with_stock",
      "out_of_service_assigned",
    ]);
    expect(forecast.alertCount).toBe(2);
    expect(upcomingWeekendRange(SUN)).toEqual({ from: SUN, to: SUN });

    // Proven shortage on an asymmetric kit accessory absent from shared pool minimum.
    const asymmetric = computeStockForecast({
      allocations: [],
      bookings: [
        stockForecastBooking(1, { listingId: 1, window: SAT_WIN }),
        stockForecastBooking(2, { listingId: 2, window: SAT_WIN }),
      ],
      days: [SAT],
      itemLinks: [{ listingId: 2, quantityRequired: 1, stockItemId: 1 }],
      items: [
        stockDemandItem(1, { name: "Spk A", poolId: 10, sku: "SPK-A" }),
        stockDemandItem(2, { name: "Spk B", poolId: 10, sku: "SPK-B" }),
        stockDemandItem(3, {
          name: "Special Lead",
          quantity: 1,
          sku: "SPL-1",
          trackingMode: "bulk",
        }),
      ],
      kitLinks: [stockKitLink(2, 3, { quantityRequired: 2 })],
      poolLinks: [{ listingId: 1, poolId: 10, quantityRequired: 1 }],
      pools: [{ id: 10, name: "Speakers" }],
      today: SAT,
    });
    expect(asymmetric.days[0]?.resources.find((r) => r.id === 3)).toMatchObject(
      { allocated: 0, needed: 2, shortage: 1, usableSupply: 1 },
    );
  });

  it("caps bulk allocation forms at MAX_TRANSITION_TARGETS with honest batch labels", () => {
    const total = MAX_TRANSITION_TARGETS + 5;
    const reservedRows = Array.from({ length: total }, (_, index) => ({
      id: index + 1,
      locationId: 1,
      locationPath: "WH/A",
      revision: 1,
      status: "reserved" as const,
    }));
    const checkedOutRows = Array.from({ length: total }, (_, index) => ({
      id: index + 1001,
      locationId: index === 0 ? 1 : 2,
      locationPath: index === 0 ? "WH/A" : "WH/B",
      revision: 1,
      status: "checked_out" as const,
    }));
    const html = String(
      allocationActions({
        returnTo: "/admin/attendees/1/stock",
        rows: [...reservedRows, ...checkedOutRows],
      }),
    );
    expect(html).toContain(
      t("stock.allocation.checkout_batch", {
        limit: MAX_TRANSITION_TARGETS,
        total,
      }),
    );
    expect(html).toContain(
      t("stock.allocation.return_batch", {
        limit: MAX_TRANSITION_TARGETS,
        total,
      }),
    );
    const hiddenTargets = html.match(/name="target"/g) ?? [];
    expect(hiddenTargets).toHaveLength(MAX_TRANSITION_TARGETS * 2);
  });
});
