import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { camelCaseKeys } from "#shared/column-names.ts";
import { FormParams } from "#shared/form-data.ts";
import {
  AllocationTransitionBodySchema,
  CreateStockAllocationBodySchema,
  MAX_TRANSITION_TARGETS,
  ReviewedAssignBodySchema,
  readAllocationTransitionForm,
  readReviewedAssignForm,
  readTransferHoldForm,
  StockAllocationConflictSchema,
  StockAllocationWarningSchema,
  TransferHoldBodySchema,
  transferHoldCommandFromWire,
  wireBookingWindow,
} from "#shared/stock/allocations/wire.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

describe("stock allocation wire schemas and HTML forms", () => {
  const ids = { listingAttendeeId: 12, stockItemId: 7 };
  const reserved = {
    ...ids,
    includeKit: false,
    quantity: 1,
    status: "reserved",
  } as const;
  const checkedOut = {
    ...ids,
    includeKit: true,
    quantity: 3,
    status: "checked_out",
  } as const;

  it("defaults the request and omits an absent replay key", () => {
    const wire = { listing_attendee_id: 1, stock_item_id: 2 };
    const defaults = v.parse(CreateStockAllocationBodySchema, wire);
    expect(defaults).toEqual({
      ...wire,
      include_kit: false,
      quantity: 1,
      status: "reserved",
    });
    const withoutKey = camelCaseKeys(defaults);
    expect(withoutKey).toEqual({
      ...reserved,
      listingAttendeeId: 1,
      stockItemId: 2,
    });
    expect("idempotencyKey" in withoutKey).toBe(false);

    const explicit = v.parse(CreateStockAllocationBodySchema, {
      idempotency_key: "alloc-key-01",
      include_kit: true,
      listing_attendee_id: 12,
      quantity: 3,
      status: "checked_out",
      stock_item_id: 7,
    });
    expect(camelCaseKeys(explicit)).toEqual({
      ...checkedOut,
      idempotencyKey: "alloc-key-01",
    });
  });

  it("accepts each blocker reason and warning kind but not an empty value", () => {
    const blockerEntries =
      StockAllocationConflictSchema.options[0].entries.blockers.item.entries;
    const cases = [
      [
        blockerEntries.reason,
        [
          "date_conflict",
          "insufficient_quantity",
          "item_checked_out",
          "item_unavailable",
          "quantity_unit",
        ],
      ],
      [
        StockAllocationWarningSchema.entries.kind,
        ["bulk_future_shortage", "unit_future_reservations"],
      ],
    ] as const;
    for (const [schema, values] of cases) {
      for (const value of values) expect(v.parse(schema, value)).toBe(value);
      expect(v.is(schema, "")).toBe(false);
    }
    const available = blockerEntries.available;
    expect(v.is(available, 0)).toBe(true);
    expect(v.is(available, undefined)).toBe(true);
    expect(v.is(available, -1)).toBe(false);
    expect(v.is(available, 1.5)).toBe(false);
  });

  it("reads reviewed assign forms, checks customer identity, and refuses near misses", () => {
    const startDay = parseDateStringOrThrow("2026-06-13", "start");
    const endDay = parseDateStringOrThrow("2026-06-14", "end");
    const base =
      "kind=assign&attendeeId=9&listingAttendeeId=12&expectedOrderQuantity=1&stockItemId=7&quantity=1&status=reserved&idempotencyKey=assign-key-1";
    expect(
      readReviewedAssignForm(
        new FormParams(
          `${base}&expectedDated=1&expectedStartDay=2026-06-13&expectedEndDay=2026-06-14`,
        ),
        9,
      ),
    ).toEqual({
      ok: true,
      value: {
        attendeeId: 9,
        expectedDates: { endDay, startDay },
        expectedOrderQuantity: 1,
        idempotencyKey: "assign-key-1",
        includeKit: false,
        kind: "assign",
        listingAttendeeId: 12,
        quantity: 1,
        status: "reserved",
        stockItemId: 7,
      },
    });
    expect(
      readReviewedAssignForm(
        new FormParams(
          `${base.replace("quantity=1&status=reserved", "quantity=3&status=checked_out")}&expectedDated=0&includeKit=1`,
        ),
        9,
      ),
    ).toMatchObject({
      ok: true,
      value: {
        expectedDates: null,
        includeKit: true,
        kind: "assign",
        quantity: 3,
        status: "checked_out",
      },
    });
    for (const [query, routeAttendeeId, error] of [
      [`${base}&expectedDated=0`, 99, "booking_missing"],
      [
        `${base.replace("attendeeId=9", "attendeeId=")}&expectedDated=0`,
        9,
        "booking_missing",
      ],
      [
        `${base.replace("listingAttendeeId=12", "listingAttendeeId=")}&expectedDated=0`,
        9,
        "booking_missing",
      ],
      [
        `${base.replace("stockItemId=7", "stockItemId=")}&expectedDated=0`,
        9,
        "item_missing",
      ],
      [
        `${base.replace("quantity=1", "quantity=0")}&expectedDated=0`,
        9,
        "quantity_invalid",
      ],
      [
        `${base.replace("quantity=1", "quantity=10001")}&expectedDated=0`,
        9,
        "quantity_invalid",
      ],
      [base, 9, "invalid_request"],
      [
        `${base.replace("status=reserved", "status=bogus")}&expectedDated=0`,
        9,
        "invalid_request",
      ],
      [
        "kind=transfer_hold&revision=1&holdId=21&holdRevision=3&attendeeId=9&listingAttendeeId=12&expectedOrderQuantity=1&expectedDated=0&stockItemId=7&quantity=1&idempotencyKey=transfer-k1",
        9,
        "invalid_request",
      ],
    ] as const) {
      expect(
        readReviewedAssignForm(new FormParams(query), routeAttendeeId),
      ).toEqual({ error, ok: false });
    }
    expect(
      v.safeParse(ReviewedAssignBodySchema, {
        attendee_id: 9,
        expected_dates: null,
        expected_order_quantity: 1,
        idempotency_key: "assign-key-2",
        include_kit: false,
        kind: "assign",
        listing_attendee_id: 12,
        quantity: 1,
        status: "reserved",
        stock_item_id: 7,
      }).success,
    ).toBe(true);
  });

  it("reads single and repeated targets in order and rejects invalid forms", () => {
    const read = (query: string) =>
      readAllocationTransitionForm(new FormParams(query));
    const first = { id: 5, revision: 2 };
    const cases = [
      ["allocationId=5&revision=2", "check_out", [first]],
      ["target=5:1", "check_out", [{ id: 5, revision: 1 }]],
      ["target=5:2&target=6:1", "check_out", [first, { id: 6, revision: 1 }]],
    ] as const;
    for (const [fields, event, targets] of cases) {
      expect(read(`event=${event}&${fields}`)).toEqual({
        ok: true,
        value: { event, targets },
      });
    }
    for (const badEvent of ["bad", "mark_lost"]) {
      expect(read(`event=${badEvent}&target=1:1`)).toEqual({
        error: "invalid_event",
        ok: false,
      });
    }
    expect(
      read(
        "event=return&allocationId=5&revision=2&expectedLocationId=10&expectedLocationPath=%20%20",
      ),
    ).toEqual({ error: "invalid_targets", ok: false });
    expect(
      v.safeParse(AllocationTransitionBodySchema, {
        event: "return",
        expected_location_id: 10,
        expected_location_path: "  WH/A/B2  ",
        revision: 1,
      }),
    ).toMatchObject({
      output: { expected_location_path: "WH/A/B2" },
      success: true,
    });
    for (const badBody of [
      { event: "mark_lost", revision: 1 },
      { event: "mark_lost", preview_token: " ", revision: 1 },
      { event: "return", preview_token: "token", revision: 1 },
      { event: "cancel", preview_token: "token", revision: 1 },
      { event: "check_out", preview_token: "token", revision: 1 },
      {
        event: "mark_lost",
        expected_location_id: 10,
        preview_token: "token",
        revision: 1,
      },
      { event: "return", expected_location_path: "WH/A", revision: 1 },
      { event: "check_out", expected_location_id: 10, revision: 1 },
      { event: "check_out", extra: true, revision: 1 },
    ]) {
      expect(v.safeParse(AllocationTransitionBodySchema, badBody).success).toBe(
        false,
      );
    }
    for (const fields of [
      "",
      "allocationId=5",
      "revision=1",
      "target=bad",
      "target=12",
      "target=a:1",
      "target=5:a",
      "target=0:1",
      "target=5:0",
      "target=1:2:3",
      "target=5:2&target=6:0",
      Array.from(
        { length: MAX_TRANSITION_TARGETS + 1 },
        (_, i) => `target=${i + 1}:1`,
      ).join("&"),
    ]) {
      expect(read(`event=check_out&${fields}`)).toEqual({
        error: "invalid_targets",
        ok: false,
      });
    }
  });

  it("validates every allocation conflict variant and rejects non-ISO conflict_day", () => {
    const validBodies = [
      {
        blockers: [
          {
            conflict_day: "2026-06-13",
            item_id: 2,
            name: "Pole",
            reason: "date_conflict",
            requested: 1,
            sku: "POLE-1",
          },
        ],
        code: "kit_blocked",
        error: "Blocked",
      },
      { code: "date_conflict", conflict_day: "2026-06-13", error: "Conflict" },
      { code: "date_conflict", error: "Conflict" },
      {
        available: 2,
        code: "insufficient_quantity",
        conflict_day: "2026-06-13",
        error: "Short",
        requested: 5,
      },
      {
        available: 0,
        code: "insufficient_quantity",
        error: "Short",
        requested: 1,
      },
      { code: "idempotency_conflict", error: "Mismatch" },
      { code: "item_checked_out", error: "Out" },
      { code: "manual_hold", error: "Held" },
      { code: "not_manual_hold", error: "Not held" },
      { code: "stale", error: "Stale" },
      {
        code: "order_changed",
        current_dates: { end_day: "2026-06-15", start_day: "2026-06-14" },
        current_order_quantity: 2,
        error: "Changed",
        expected_dates: null,
        expected_order_quantity: 1,
      },
    ] as const;
    for (const body of validBodies) {
      expect(v.safeParse(StockAllocationConflictSchema, body).success).toBe(
        true,
      );
    }
    expect(
      v.safeParse(StockAllocationConflictSchema, {
        code: "date_conflict",
        conflict_day: "not-a-date",
        error: "Conflict",
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(StockAllocationConflictSchema, {
        blockers: [
          {
            conflict_day: "2026/06/13",
            item_id: 2,
            name: "Pole",
            reason: "date_conflict",
            requested: 1,
            sku: "POLE-1",
          },
        ],
        code: "kit_blocked",
        error: "Kit blocked",
      }).success,
    ).toBe(false);
  });

  it("validates manual-hold transfer payloads and forms, refusing near misses", () => {
    const startDay = parseDateStringOrThrow("2026-06-13", "start");
    const endDay = parseDateStringOrThrow("2026-06-14", "end");
    expect(wireBookingWindow(null)).toBe(null);
    expect(wireBookingWindow({ endDay, startDay })).toEqual({
      end_day: "2026-06-14",
      start_day: "2026-06-13",
    });

    const validWire = {
      attendee_id: 9,
      expected_dates: { end_day: "2026-06-14", start_day: "2026-06-13" },
      expected_order_quantity: 1,
      hold_id: 21,
      hold_revision: 3,
      idempotency_key: "transfer-key-1",
      include_kit: true,
      kind: "transfer_hold" as const,
      listing_attendee_id: 12,
      quantity: 1,
      revision: 2,
      stock_item_id: 7,
    };
    const parsedWire = v.parse(TransferHoldBodySchema, validWire);
    const expectedTransfer = {
      attendeeId: 9,
      expectedDates: { endDay, startDay },
      expectedOrderQuantity: 1,
      holdId: 21,
      holdRevision: 3,
      idempotencyKey: "transfer-key-1",
      includeKit: true,
      kind: "transfer_hold",
      listingAttendeeId: 12,
      quantity: 1,
      revision: 2,
      stockItemId: 7,
    };
    expect(transferHoldCommandFromWire(parsedWire)).toEqual(expectedTransfer);
    expect(
      transferHoldCommandFromWire(
        v.parse(TransferHoldBodySchema, { ...validWire, expected_dates: null }),
      ).expectedDates,
    ).toBe(null);

    const nearMisses = [
      { ...validWire, hold_id: undefined },
      { ...validWire, hold_id: 0 },
      { ...validWire, hold_revision: undefined },
      { ...validWire, hold_revision: -1 },
      { ...validWire, revision: undefined },
      { ...validWire, expected_dates: undefined },
      {
        ...validWire,
        expected_dates: { end_day: "2026-06-13", start_day: "2026-06-13" },
      },
      { ...validWire, extra_field: true },
      { ...validWire, status: "checked_out" },
    ];
    for (const bad of nearMisses) {
      expect(v.safeParse(TransferHoldBodySchema, bad).success).toBe(false);
    }

    const baseForm =
      "kind=transfer_hold&revision=2&holdId=21&holdRevision=3&attendeeId=9&listingAttendeeId=12&expectedOrderQuantity=1&quantity=1&includeKit=1&idempotencyKey=transfer-key-1";
    expect(
      readTransferHoldForm(
        new FormParams(
          `${baseForm}&expectedDated=1&expectedStartDay=2026-06-13&expectedEndDay=2026-06-14`,
        ),
        7,
      ),
    ).toEqual({
      ok: true,
      value: expectedTransfer,
    });
    expect(
      readTransferHoldForm(new FormParams(`${baseForm}&expectedDated=0`), 7),
    ).toMatchObject({ ok: true, value: { expectedDates: null } });
    expect(
      readTransferHoldForm(
        new FormParams(
          "kind=assign&status=reserved&attendeeId=9&listingAttendeeId=12&expectedOrderQuantity=1&expectedDated=0&quantity=1&idempotencyKey=assign-key-3",
        ),
        7,
      ),
    ).toEqual({ error: "invalid_request", ok: false });
    for (const invalid of [
      baseForm,
      `${baseForm.replace("&holdId=21", "")}&expectedDated=0`,
      `${baseForm.replace("&holdRevision=3", "")}&expectedDated=0`,
    ]) {
      expect(readTransferHoldForm(new FormParams(invalid), 7)).toEqual({
        error: "invalid_request",
        ok: false,
      });
    }
    expect(
      readTransferHoldForm(
        new FormParams(
          `${baseForm.replace("quantity=1", "quantity=0")}&expectedDated=0`,
        ),
        7,
      ),
    ).toEqual({ error: "quantity_invalid", ok: false });
  });
});
