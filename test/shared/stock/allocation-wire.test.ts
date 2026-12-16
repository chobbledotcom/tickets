import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { camelCaseKeys } from "#shared/column-names.ts";
import { FormParams } from "#shared/form-data.ts";
import {
  CreateStockAllocationBodySchema,
  MAX_TRANSITION_TARGETS,
  readAllocateStockForm,
  readAllocationTransitionForm,
  readTransferHoldForm,
  StockAllocationConflictSchema,
  StockAllocationWarningSchema,
  TransferHoldBodySchema,
  transferHoldCommandFromWire,
  wireBookingWindow,
} from "#shared/stock/allocation-wire.ts";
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

  it("reads kit flags, quantities and statuses from the allocation form", () => {
    const fields = "listingAttendeeId=12&stockItemId=7";
    for (const [extra, value] of [
      ["", reserved],
      ["&includeKit=1", { ...reserved, includeKit: true }],
      ["&includeKit=1&quantity=3&status=checked_out", checkedOut],
    ] as const) {
      const form = new FormParams(fields + extra);
      expect(readAllocateStockForm(form)).toEqual({ ok: true, value });
    }
    for (const [query, error] of [
      ["stockItemId=7", "booking_missing"],
      ["listingAttendeeId=12", "item_missing"],
      [`${fields}&quantity=0`, "quantity_invalid"],
      [`${fields}&quantity=10001`, "quantity_invalid"],
      [`${fields}&status=bogus`, "status_invalid"],
    ] as const) {
      const form = new FormParams(query);
      expect(readAllocateStockForm(form)).toEqual({ error, ok: false });
    }
  });

  it("reads single and repeated targets in order and rejects invalid forms", () => {
    const read = (query: string) =>
      readAllocationTransitionForm(new FormParams(query));
    const first = { id: 5, revision: 2 };
    const cases = [
      ["allocationId=5&revision=2", "check_out", [first]],
      ["target=5:1", "check_out", [{ id: 5, revision: 1 }]],
      ["target=5:2&target=6:1", "return", [first, { id: 6, revision: 1 }]],
    ] as const;
    for (const [fields, event, targets] of cases) {
      expect(read(`event=${event}&${fields}`)).toEqual({
        ok: true,
        value: { event, targets },
      });
    }
    expect(read("event=bad&target=1:1")).toEqual({
      error: "invalid_event",
      ok: false,
    });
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
      expect(read(`event=return&${fields}`)).toEqual({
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
      idempotency_key: "transfer-key-1",
      include_kit: true,
      kind: "transfer_hold" as const,
      listing_attendee_id: 12,
      quantity: 1,
      revision: 2,
      stock_item_id: 7,
    };
    const parsedWire = v.parse(TransferHoldBodySchema, validWire);
    expect(transferHoldCommandFromWire(parsedWire)).toEqual({
      attendeeId: 9,
      expectedDates: { endDay, startDay },
      expectedOrderQuantity: 1,
      idempotencyKey: "transfer-key-1",
      includeKit: true,
      listingAttendeeId: 12,
      quantity: 1,
      revision: 2,
      stockItemId: 7,
    });
    expect(
      transferHoldCommandFromWire(
        v.parse(TransferHoldBodySchema, { ...validWire, expected_dates: null }),
      ).expectedDates,
    ).toBe(null);

    const nearMisses = [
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
      "kind=transfer_hold&revision=2&attendeeId=9&listingAttendeeId=12&expectedOrderQuantity=1&quantity=1&includeKit=1&idempotencyKey=transfer-key-1";
    expect(
      readTransferHoldForm(
        new FormParams(
          `${baseForm}&expectedDated=1&expectedStartDay=2026-06-13&expectedEndDay=2026-06-14`,
        ),
        7,
      ),
    ).toEqual({
      ok: true,
      value: {
        attendeeId: 9,
        expectedDates: { endDay, startDay },
        expectedOrderQuantity: 1,
        idempotencyKey: "transfer-key-1",
        includeKit: true,
        listingAttendeeId: 12,
        quantity: 1,
        revision: 2,
        stockItemId: 7,
      },
    });
    expect(
      readTransferHoldForm(new FormParams(`${baseForm}&expectedDated=0`), 7),
    ).toMatchObject({ ok: true, value: { expectedDates: null } });
    expect(readTransferHoldForm(new FormParams(baseForm), 7)).toEqual({
      error: "invalid_request",
      ok: false,
    });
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
