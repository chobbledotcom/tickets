/** Exhaustive pure unit tests for date-aware stock allocations, sweep-line
 *  peak overlap checks, kit planning, replay matching, and run-sheet SKUs. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type ActiveAllocationInterval,
  allocationReplayMatches,
  type BookingWindow,
  bookingWindowOf,
  checkedOutQuantityOf,
  checkNewAllocationForItem,
  checkOutTransitionRefusal,
  formatRunSheetStockSkus,
  isWindowOverdueOn,
  peakOverlappingQuantity,
  planAllocationItems,
  STOCK_ALLOCATION_FAILURE_STATUS,
  windowCoversDay,
  windowsOverlap,
} from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import type {
  AllocationCreateStatus,
  StockAllocationStatus,
} from "#shared/stock/machines.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

const day = (text: string) => parseDateStringOrThrow(text, "test day");

const win = (start: string, end: string): BookingWindow => ({
  endDay: day(end),
  startDay: day(start),
});

const alloc = (
  quantity: number,
  status: StockAllocationStatus,
  window: BookingWindow,
): ActiveAllocationInterval => ({ quantity, status, window });

const unitItem = (
  overrides: Partial<StockItemCoreFields> = {},
): StockItemCoreFields => ({
  id: 1,
  name: "Bell Tent #1",
  quantity: 1,
  sku: "TENT-01",
  status: "available",
  trackingMode: "unit",
  ...overrides,
});

const bulkItem = (
  overrides: Partial<StockItemCoreFields> = {},
): StockItemCoreFields => ({
  id: 2,
  name: "Folding Chairs",
  quantity: 20,
  sku: "CHAIR-FOLD",
  status: "available",
  trackingMode: "bulk",
  ...overrides,
});

const checkNew = (
  item: StockItemCoreFields,
  existingActive: readonly ActiveAllocationInterval[],
  requestedQuantity: number,
  targetStatus: AllocationCreateStatus,
  targetWindow: BookingWindow,
) =>
  checkNewAllocationForItem({
    existingActive,
    item,
    requestedQuantity,
    targetStatus,
    targetWindow,
  });

const checkOut = (
  item: StockItemCoreFields,
  existingActive: readonly ActiveAllocationInterval[],
  allocationQuantity: number,
) => checkOutTransitionRefusal({ allocationQuantity, existingActive, item });

describe("stock allocation pure rules", () => {
  it("maps every allocation refusal to its HTTP status", () => {
    expect(STOCK_ALLOCATION_FAILURE_STATUS).toEqual({
      booking_missing: 400,
      booking_no_quantity: 400,
      date_conflict: 409,
      idempotency_conflict: 409,
      insufficient_quantity: 409,
      item_checked_out: 409,
      item_missing: 400,
      item_unavailable: 409,
      kit_blocked: 409,
      not_yours: 403,
      notFound: 404,
      quantity_unit: 400,
      refused: 409,
      stale: 409,
    });
  });

  describe("bookingWindowOf & window predicates", () => {
    it("derives half-open windows for daily, single-day, dated, and undated bookings", () => {
      const windowOf = (
        startAt: string | null,
        endAt: string | null = null,
        listingDate = "",
        timezone = "UTC",
      ) => bookingWindowOf({ endAt, listingDate, startAt, timezone });
      const sat = win("2026-06-13", "2026-06-14");
      expect(
        windowOf(
          "2026-06-13T00:00:00Z",
          "2026-06-15T00:00:00.000Z",
          "",
          "Europe/London",
        ),
      ).toEqual(win("2026-06-13", "2026-06-15"));

      // Missing, empty, or degenerate end_at defaults to a single day.
      for (const endAt of [null, "", "2026-06-13T00:00:00Z"]) {
        expect(windowOf("2026-06-13T00:00:00Z", endAt)).toEqual(sat);
      }

      // Dated standard listing converts UTC instant in site timezone (BST = UTC+1).
      for (const startAt of [null, ""]) {
        expect(
          windowOf(startAt, null, "2026-06-13T23:30:00.000Z", "Europe/London"),
        ).toEqual(win("2026-06-14", "2026-06-15"));
        expect(windowOf(startAt)).toBe(null);
      }

      // Corrupt stored dates throw loudly with the named source.
      expect(() => windowOf("not-a-date")).toThrow(
        "a stored booking start date",
      );
      expect(() => windowOf("2026-06-13T00:00:00Z", "not-a-date")).toThrow(
        "a stored booking end date",
      );
      expect(() => windowOf(null, null, "+010000-01-01T00:00:00Z")).toThrow(
        "a stored listing date",
      );
    });

    it("handles half-open adjacency, overlap, day coverage, and overdue detection", () => {
      const sat = win("2026-06-13", "2026-06-14");
      const sun = win("2026-06-14", "2026-06-15");
      const wknd = win("2026-06-13", "2026-06-15");

      expect(windowsOverlap(sat, sun)).toBe(false);
      expect(windowsOverlap(sun, sat)).toBe(false);
      expect(windowsOverlap(sat, wknd)).toBe(true);
      expect(windowsOverlap(wknd, sun)).toBe(true);
      expect(windowsOverlap(null, sat)).toBe(true);
      expect(windowsOverlap(sat, null)).toBe(true);
      expect(windowsOverlap(null, null)).toBe(true);

      expect(windowCoversDay(wknd, day("2026-06-12"))).toBe(false);
      expect(windowCoversDay(wknd, day("2026-06-13"))).toBe(true);
      expect(windowCoversDay(wknd, day("2026-06-14"))).toBe(true);
      expect(windowCoversDay(wknd, day("2026-06-15"))).toBe(false);
      expect(windowCoversDay(null, day("2026-06-13"))).toBe(false);

      expect(isWindowOverdueOn(sat, day("2026-06-13"))).toBe(false);
      expect(isWindowOverdueOn(sat, day("2026-06-14"))).toBe(true);
      expect(isWindowOverdueOn(sat, day("2026-06-15"))).toBe(true);
      expect(isWindowOverdueOn(null, day("2026-06-15"))).toBe(false);
    });
  });

  describe("peakOverlappingQuantity & checkedOutQuantityOf", () => {
    it("computes exact sweep-line peaks without double-counting adjacent days", () => {
      // Unsorted reverse order forces day comparisons in both directions and end-before-start tie-breaks.
      const existing: ActiveAllocationInterval[] = [
        alloc(9, "reserved", win("2026-06-14", "2026-06-15")),
        alloc(12, "reserved", win("2026-06-13", "2026-06-14")),
        alloc(5, "checked_out", win("2026-06-13", "2026-06-15")),
      ];
      expect(
        peakOverlappingQuantity(existing, win("2026-06-13", "2026-06-15")),
      ).toEqual({ conflictDay: day("2026-06-13"), peak: 17 });
      expect(
        peakOverlappingQuantity(
          [
            alloc(10, "reserved", win("2026-06-14", "2026-06-15")),
            alloc(10, "reserved", win("2026-06-13", "2026-06-14")),
          ],
          win("2026-06-13", "2026-06-15"),
        ),
      ).toEqual({ conflictDay: day("2026-06-13"), peak: 10 });
      expect(
        peakOverlappingQuantity(existing, win("2026-06-14", "2026-06-15")),
      ).toEqual({ conflictDay: day("2026-06-14"), peak: 14 });
      expect(
        peakOverlappingQuantity(existing, win("2026-06-15", "2026-06-16")),
      ).toEqual({ conflictDay: day("2026-06-15"), peak: 0 });
      expect(peakOverlappingQuantity(existing, null)).toEqual({
        conflictDay: day("2026-06-13"),
        peak: 17,
      });
      const withUndated: ActiveAllocationInterval[] = [
        ...existing,
        alloc(3, "reserved", null),
      ];
      expect(
        peakOverlappingQuantity(withUndated, win("2026-06-14", "2026-06-15")),
      ).toEqual({ conflictDay: day("2026-06-14"), peak: 17 });
      expect(
        peakOverlappingQuantity([alloc(3, "reserved", null)], null),
      ).toEqual({ conflictDay: null, peak: 3 });

      expect(checkedOutQuantityOf(existing)).toBe(5);
    });
  });

  describe("checkNewAllocationForItem", () => {
    const sat = win("2026-06-13", "2026-06-14");
    const sun = win("2026-06-14", "2026-06-15");
    const wknd = win("2026-06-13", "2026-06-15");

    it("allows non-overlapping weekend reservations and guards unit checkout", () => {
      const aliceSat = [alloc(1, "reserved", sat)];
      const aliceOut = [alloc(1, "checked_out", sat)];
      const cases = [
        [
          unitItem({ status: "reserved" }),
          aliceSat,
          "reserved",
          sun,
          { ok: true, value: undefined },
        ],
        [
          unitItem({ status: "reserved" }),
          aliceSat,
          "reserved",
          wknd,
          {
            error: { code: "date_conflict", conflictDay: day("2026-06-13") },
            ok: false,
          },
        ],
        [
          unitItem({ status: "checked_out" }),
          aliceOut,
          "reserved",
          sun,
          { ok: true, value: undefined },
        ],
        [
          unitItem({ status: "checked_out" }),
          aliceOut,
          "checked_out",
          sun,
          { error: { code: "item_unavailable" }, ok: false },
        ],
        [
          unitItem({ status: "available" }),
          aliceOut,
          "checked_out",
          sun,
          { error: { code: "item_checked_out" }, ok: false },
        ],
      ] as const;
      for (const [item, active, target, window, expected] of cases) {
        expect(checkNew(item, active, 1, target, window)).toEqual(expected);
      }
    });

    it("refuses quantity > 1 on unit, out-of-service items, and bulk over-allocations", () => {
      expect(checkNew(unitItem(), [], 2, "reserved", sat)).toEqual({
        error: { code: "quantity_unit" },
        ok: false,
      });
      for (const item of [
        unitItem({ status: "maintenance" }),
        bulkItem({ status: "maintenance" }),
      ]) {
        expect(checkNew(item, [], 1, "reserved", sat)).toEqual({
          error: { code: "item_unavailable" },
          ok: false,
        });
      }

      const bulkCases = [
        [
          [alloc(12, "reserved", sat)],
          10,
          "reserved",
          wknd,
          8,
          day("2026-06-13"),
        ],
        [
          [alloc(20, "reserved", sat)],
          1,
          "reserved",
          sat,
          0,
          day("2026-06-13"),
        ],
        [
          [alloc(22, "reserved", sat)],
          1,
          "reserved",
          sat,
          0,
          day("2026-06-13"),
        ],
        [
          [alloc(15, "checked_out", win("2026-06-12", "2026-06-13"))],
          8,
          "checked_out",
          sun,
          5,
          day("2026-06-14"),
        ],
        [[alloc(22, "checked_out", null)], 1, "checked_out", null, 0, null],
      ] as const;
      for (const [
        active,
        requested,
        target,
        window,
        available,
        conflictDay,
      ] of bulkCases) {
        expect(checkNew(bulkItem(), active, requested, target, window)).toEqual(
          {
            error: {
              available,
              code: "insufficient_quantity",
              conflictDay,
              requested,
            },
            ok: false,
          },
        );
      }
    });
  });

  describe("checkOutTransitionRefusal", () => {
    it("enforces physical checkout exclusivity for units and bulk items", () => {
      const sat = win("2026-06-13", "2026-06-14");
      const sun = win("2026-06-14", "2026-06-15");
      const fri = win("2026-06-12", "2026-06-13");
      const cases = [
        [
          unitItem({ status: "reserved" }),
          [alloc(1, "reserved", sun)],
          1,
          null,
        ],
        [
          unitItem({ status: "checked_out" }),
          [alloc(1, "checked_out", sat)],
          1,
          "item_checked_out",
        ],
        [
          unitItem({ status: "reserved" }),
          [alloc(1, "checked_out", sat)],
          1,
          "item_checked_out",
        ],
        [unitItem({ status: "maintenance" }), [], 1, "item_unavailable"],
        [bulkItem({ status: "damaged" }), [], 5, "item_unavailable"],
        [
          bulkItem(),
          [alloc(15, "checked_out", fri)],
          10,
          "insufficient_quantity",
        ],
        [bulkItem(), [alloc(15, "checked_out", fri)], 5, null],
      ] as const;
      for (const [item, active, qty, expected] of cases) {
        expect(checkOut(item, active, qty)).toBe(expected);
      }
    });
  });

  describe("kit planning, replay matching, and run-sheet SKUs", () => {
    it("expands diamond kit DAGs for required accessories only", () => {
      const link = (
        parentItemId: number,
        accessoryItemId: number,
        quantityRequired: number,
        requiredInKit = true,
      ) => ({
        accessoryItemId,
        packedInsideParent: false,
        parentItemId,
        quantityRequired,
        requiredInKit,
      });
      const links = [
        link(1, 2, 2),
        link(1, 3, 1),
        link(2, 4, 3),
        link(3, 4, 2),
        link(1, 5, 4, false),
      ];
      expect(
        planAllocationItems({
          includeKit: false,
          kitLinks: links,
          quantity: 2,
          rootItemId: 1,
        }),
      ).toEqual([{ isAccessory: false, itemId: 1, quantity: 2 }]);
      expect(
        planAllocationItems({
          includeKit: true,
          kitLinks: links,
          quantity: 2,
          rootItemId: 1,
        }),
      ).toEqual([
        { isAccessory: false, itemId: 1, quantity: 2 },
        { isAccessory: true, itemId: 2, quantity: 4 },
        { isAccessory: true, itemId: 3, quantity: 2 },
        { isAccessory: true, itemId: 4, quantity: 16 },
      ]);
    });

    it("checks idempotency replay compatibility on every field and reachability", () => {
      const stored = {
        listingAttendeeId: 10,
        quantity: 2,
        status: "checked_out" as const,
        stockItemId: 5,
      };
      const base = {
        listingAttendeeId: 10,
        quantity: 2,
        status: "reserved" as const,
        stockItemId: 5,
      };
      expect(allocationReplayMatches(stored, base)).toBe(true);
      expect(
        allocationReplayMatches(stored, { ...base, listingAttendeeId: 11 }),
      ).toBe(false);
      expect(allocationReplayMatches(stored, { ...base, stockItemId: 6 })).toBe(
        false,
      );
      expect(allocationReplayMatches(stored, { ...base, quantity: 3 })).toBe(
        false,
      );
      expect(
        allocationReplayMatches(
          { ...stored, status: "reserved" },
          { ...base, status: "checked_out" },
        ),
      ).toBe(false);
    });

    it("formats run-sheet SKU summary cleanly", () => {
      expect(
        formatRunSheetStockSkus([
          { quantity: 1, sku: "TENT-01" },
          { quantity: 20, sku: "CHAIR-FOLD" },
        ]),
      ).toBe("TENT-01, CHAIR-FOLD ×20");
      expect(formatRunSheetStockSkus([])).toBe("");
    });
  });
});
