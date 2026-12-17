import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { ADMIN_FEATURES_BY_KEY } from "#shared/admin-features.ts";
import { FormParams } from "#shared/form-data.ts";
import { formatReturnLocationOverloads } from "#shared/records/stock-return-overload.ts";
import {
  addsLocationOverload,
  findReturnLocationOverloads,
  type ReturnLocationOverload,
} from "#shared/stock/allocations/return-overload.ts";
import { readAllocationTransitionForm } from "#shared/stock/allocations/wire.ts";
import type { StockPhysicalItem } from "#shared/stock/calculators.ts";
import { planApprovalErrorKey } from "#shared/stock/plan/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { adminFeaturePage } from "#templates/admin/settings/features.tsx";
import { stockAllocationMarkLostPage } from "#templates/admin/stock/allocation-actions.tsx";
import type { AdminSession } from "#types";

const makeLoc = (
  id: number,
  path: string,
  parentId: number | null,
  limits: {
    readonly maxVolumeCm3?: number | null;
    readonly maxWeightG?: number | null;
  } = {},
) => ({
  id,
  innerHeightMm: null,
  innerLengthMm: null,
  innerWidthMm: null,
  maxVolumeCm3: limits.maxVolumeCm3 ?? null,
  maxWeightG: limits.maxWeightG ?? null,
  parentId,
  path,
});

const makeItem = (
  overrides: Partial<StockPhysicalItem> & {
    readonly id: number;
    readonly locationId: number;
  },
): StockPhysicalItem => ({
  heightMm: null,
  lengthMm: null,
  quantity: 1,
  status: "available",
  trackingMode: "unit",
  weightG: null,
  widthMm: null,
  ...overrides,
});

describe("findReturnLocationOverloads", () => {
  it("flags both destination bin and overloaded ancestor bins for bulk and unit returns", () => {
    const locations = [
      makeLoc(1, "WH", null, { maxWeightG: 4000 }),
      makeLoc(2, "WH/A", 1, { maxWeightG: 2000 }),
      makeLoc(3, "WH/B", 1, { maxVolumeCm3: 1000 }),
    ];
    const itemsAfter = [
      makeItem({
        id: 10,
        locationId: 2,
        quantity: 5,
        trackingMode: "bulk",
        weightG: 1000,
      }),
      makeItem({
        heightMm: 100,
        id: 11,
        lengthMm: 200,
        locationId: 3,
        status: "available",
        trackingMode: "unit",
        widthMm: 100,
      }),
      // Another bulk item still partially out (exercises checkedOutAfter keys not in returnedByItem).
      makeItem({
        id: 12,
        locationId: 2,
        quantity: 2,
        trackingMode: "bulk",
        weightG: 500,
      }),
    ];

    const overloads = findReturnLocationOverloads({
      checkedOutAfter: new Map([[12, 1]]),
      itemsAfter,
      links: [],
      locations,
      returnedByItem: new Map([
        [10, 3],
        [11, 1],
      ]),
      returnedUnitIds: new Set([11]),
    });

    expect(overloads.map((o) => o.locationPath)).toEqual([
      "WH/A",
      "WH",
      "WH/B",
    ]);
    expect(overloads[0]?.capacity.weightG.overloaded).toBe(true);
    expect(overloads[1]?.capacity.weightG.overloaded).toBe(true);
    expect(overloads[2]?.capacity.volumeCm3.overloaded).toBe(true);
  });

  it("ignores unknown measurements and returned items not on hand", () => {
    const locations = [makeLoc(1, "WH/SMALL", null, { maxWeightG: 1000 })];
    const itemsAfter = [
      makeItem({ id: 1, locationId: 1, weightG: 1000 }),
      makeItem({ id: 2, locationId: 1, weightG: null }),
    ];

    // Returning an unmeasured item into a full bin never manufactures an overload.
    expect(
      findReturnLocationOverloads({
        checkedOutAfter: new Map(),
        itemsAfter,
        links: [],
        locations,
        returnedByItem: new Map([[2, 1]]),
        returnedUnitIds: new Set([2]),
      }),
    ).toEqual([]);

    // Returning an item whose status is off-hand (absent from itemsAfter) produces no overload.
    expect(
      findReturnLocationOverloads({
        checkedOutAfter: new Map(),
        itemsAfter: [],
        links: [],
        locations,
        returnedByItem: new Map([[99, 1]]),
        returnedUnitIds: new Set(),
      }),
    ).toEqual([]);

    // Sanity check on addsLocationOverload when volume is unchanged and weight is under limit.
    const cap = {
      footprintCm2: {
        measuredItems: 0,
        packedInside: 0,
        total: 0,
        unmeasuredItems: 0,
      },
      itemCount: 1,
      totalQuantity: 1,
      volumeCm3: {
        max: 1000,
        measuredItems: 1,
        overloaded: false,
        packedInside: 0,
        percent: 50,
        remaining: 500,
        unmeasuredItems: 0,
        used: 500,
      },
      weightG: {
        max: 1000,
        measuredItems: 1,
        overloaded: false,
        percent: 50,
        remaining: 500,
        unmeasuredItems: 0,
        used: 500,
      },
    };
    expect(addsLocationOverload(cap, cap)).toBe(false);
  });
});

describe("Slice E wire, warning, and feature formatting helpers", () => {
  it("requires an exact destination for each Return target, including paths with punctuation", () => {
    const single = "event=return&allocationId=1&revision=2";
    const batch = "event=return&target=1:2&target=3:4";
    const first = {
      expectedLocationId: 10,
      expectedLocationPath: "WH/A:1",
      id: 1,
      revision: 2,
    };
    const read = (query: string) =>
      readAllocationTransitionForm(new FormParams(query));
    const location = (id: number, bin: number, path: string) =>
      `&targetLocation=${encodeURIComponent(JSON.stringify([id, bin, path]))}`;
    const a = location(1, 10, "WH/A:1");
    const b = location(3, 11, "WH/B");
    expect(
      read(`${single}&expectedLocationId=10&expectedLocationPath=WH/A:1`),
    ).toEqual({
      ok: true,
      value: { event: "return", targets: [first] },
    });
    expect(read(batch + a + b)).toEqual({
      ok: true,
      value: {
        event: "return",
        targets: [
          first,
          {
            expectedLocationId: 11,
            expectedLocationPath: "WH/B",
            id: 3,
            revision: 4,
          },
        ],
      },
    });
    for (const fields of [
      single,
      `${single}&expectedLocationId=10`,
      `${single}&expectedLocationId=abc&expectedLocationPath=WH/A`,
      `${single}&expectedLocationId=10&expectedLocationPath=WH/A&expectedLocationPath=WH/B`,
      batch,
      batch + a,
      batch + a + a,
      batch + a + b + a,
      batch + a + location(3, 0, "WH/B"),
      batch + a + location(3, 11, ""),
      `${batch + a}&targetLocation=3:11`,
    ]) {
      expect(read(fields)).toEqual({ error: "invalid_targets", ok: false });
    }
  });

  it("formats return overloads (weight, volume, unmeasured) and allocation errors", () => {
    const emptyMeasure = { measuredItems: 0, total: 0, unmeasuredItems: 0 };
    const overloads: readonly ReturnLocationOverload[] = [
      {
        capacity: {
          footprintCm2: { ...emptyMeasure, packedInside: 0 },
          itemCount: 1,
          totalQuantity: 3,
          volumeCm3: {
            max: 1000,
            measuredItems: 1,
            overloaded: true,
            packedInside: 0,
            percent: 200,
            remaining: -1000,
            unmeasuredItems: 0,
            used: 2000,
          },
          weightG: {
            max: 2000,
            measuredItems: 1,
            overloaded: true,
            percent: 150,
            remaining: -1000,
            unmeasuredItems: 0,
            used: 3000,
          },
        },
        locationId: 5,
        locationPath: "WH/BIN-1",
      },
      {
        capacity: {
          footprintCm2: { ...emptyMeasure, packedInside: 0 },
          itemCount: 2,
          totalQuantity: 4,
          volumeCm3: {
            max: 1000,
            measuredItems: 1,
            overloaded: true,
            packedInside: 0,
            percent: 150,
            remaining: -500,
            unmeasuredItems: 2,
            used: 1500,
          },
          weightG: {
            max: null,
            measuredItems: 0,
            overloaded: false,
            percent: null,
            remaining: null,
            unmeasuredItems: 2,
            used: 0,
          },
        },
        locationId: 6,
        locationPath: "WH/BIN-2",
      },
    ];
    const formatted = formatReturnLocationOverloads(overloads);
    expect(formatted).toContain("WH/BIN-1");
    expect(formatted).toContain("weight 3 kg of 2 kg");
    expect(formatted).toContain("volume 2 L of 1 L");
    expect(formatted).toContain("2 unmeasured");
    expect(planApprovalErrorKey("warehouse_disabled")).toBe(
      "stock.allocation.error.warehouse_disabled",
    );
  });

  it("renders overflow count on the Warehouse feature detail page", () => {
    const session: AdminSession = { adminLevel: "owner" };
    const html = adminFeaturePage({
      blockingOrders: {
        holdCount: 0,
        orders: [{ attendeeId: 1, attendeeName: "Order One" }],
        total: 3,
      },
      enabled: true,
      feature: ADMIN_FEATURES_BY_KEY.warehouse,
      inUse: true,
      session,
      theme: "light",
    });
    expect(html).toContain("Order One");
    expect(html).toContain(
      t("features.warehouse.active_orders_more", { count: 2 }),
    );

    const markLostHtml = stockAllocationMarkLostPage(
      {
        affectedOrders: [],
        allocation: {
          id: 49,
          itemName: "Cable",
          itemQuantity: 2,
          quantity: 1,
          revision: 1,
          sku: "CBL-1",
          status: "checked_out",
          stockItemId: 3,
          trackingMode: "bulk",
        },
        impact: {
          affectedHolds: [],
          affectedOrders: [],
          affectedRanges: [
            {
              afterShortage: 1,
              beforeShortage: 0,
              demand: 2,
              endDay: null,
              startDay: null,
            },
            {
              afterShortage: 1,
              beforeShortage: 0,
              demand: 2,
              endDay: null,
              startDay: parseDateStringOrThrow("2026-12-16", "test date"),
            },
          ],
          afterSupply: 1,
          beforeSupply: 2,
          pastOrders: [],
          undatedOrders: [
            { id: 50, quantity: 1, status: "reserved", window: null },
          ],
          warning: null,
        },
        kind: "ready",
        pastOrders: [],
        previewToken: "tok",
        undatedOrders: [
          {
            attendeeId: 2,
            attendeeName: "Undated Order",
            endAt: null,
            id: 50,
            listingDate: null,
            listingName: "Open Hire",
            quantity: 1,
            revision: 1,
            startAt: null,
            status: "reserved",
          },
        ],
      },
      session,
      "/admin/stock/items/3",
    );
    expect(markLostHtml).toContain(t("stock.allocation.undated"));
    expect(markLostHtml).toContain(
      t("stock.allocation.mark_lost_from_today", {
        day: "Wednesday 16 December 2026",
      }),
    );
  });
});
