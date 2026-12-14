/** Unit tests for stock allocation wire schemas, mappers, and HTML form readers. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { FormParams } from "#shared/form-data.ts";
import {
  allocationCreateFromWire,
  CreateStockAllocationBodySchema,
  readAllocateStockForm,
  readAllocationTransitionForm,
  StockAllocationBlockerSchema,
  StockAllocationWarningSchema,
} from "#shared/stock/allocation-wire.ts";

describe("stock allocation wire schemas and HTML forms", () => {
  it("applies defaults on create body and maps wire payloads with or without idempotency_key", () => {
    const defaults = v.parse(CreateStockAllocationBodySchema, {
      listing_attendee_id: 1,
      stock_item_id: 2,
    });
    expect(defaults).toEqual({
      include_kit: false,
      listing_attendee_id: 1,
      quantity: 1,
      status: "reserved",
      stock_item_id: 2,
    });
    const withoutKey = allocationCreateFromWire(defaults);
    expect(withoutKey).toEqual({
      includeKit: false,
      listingAttendeeId: 1,
      quantity: 1,
      status: "reserved",
      stockItemId: 2,
    });
    expect("idempotencyKey" in withoutKey).toBe(false);

    const withKey = allocationCreateFromWire(
      v.parse(CreateStockAllocationBodySchema, {
        idempotency_key: "alloc-key-01",
        include_kit: true,
        listing_attendee_id: 3,
        quantity: 4,
        status: "checked_out",
        stock_item_id: 5,
      }),
    );
    expect(withKey).toEqual({
      idempotencyKey: "alloc-key-01",
      includeKit: true,
      listingAttendeeId: 3,
      quantity: 4,
      status: "checked_out",
      stockItemId: 5,
    });
  });

  it("validates every blocker reason and warning kind while rejecting empty values", () => {
    const reasons = [
      "date_conflict",
      "insufficient_quantity",
      "item_checked_out",
      "item_unavailable",
      "quantity_unit",
    ] as const;
    for (const reason of reasons) {
      expect(
        v.safeParse(StockAllocationBlockerSchema, {
          item_id: 1,
          name: "Tent Pegs",
          reason,
          requested: 2,
          sku: "PEG-01",
        }).success,
      ).toBe(true);
    }
    expect(
      v.safeParse(StockAllocationBlockerSchema, {
        item_id: 1,
        name: "Tent Pegs",
        reason: "",
        requested: 2,
        sku: "PEG-01",
      }).success,
    ).toBe(false);

    for (const kind of [
      "bulk_future_shortage",
      "unit_future_reservations",
    ] as const) {
      expect(
        v.safeParse(StockAllocationWarningSchema, {
          affected_count: 1,
          kind,
          sku: "TENT-01",
        }).success,
      ).toBe(true);
    }
    expect(
      v.safeParse(StockAllocationWarningSchema, {
        affected_count: 1,
        kind: "",
        sku: "TENT-01",
      }).success,
    ).toBe(false);
  });

  it("reads and validates allocate stock HTML forms", () => {
    const read = (params: Record<string, string>) =>
      readAllocateStockForm(new FormParams(new URLSearchParams(params)));

    expect(
      read({
        includeKit: "true",
        listingAttendeeId: "12",
        quantity: "3",
        status: "checked_out",
        stockItemId: "7",
      }),
    ).toEqual({
      ok: true,
      value: {
        includeKit: true,
        listingAttendeeId: 12,
        quantity: 3,
        status: "checked_out",
        stockItemId: 7,
      },
    });
    expect(
      read({ includeKit: "1", listingAttendeeId: "12", stockItemId: "7" }),
    ).toEqual({
      ok: true,
      value: {
        includeKit: true,
        listingAttendeeId: 12,
        quantity: 1,
        status: "reserved",
        stockItemId: 7,
      },
    });
    expect(read({ listingAttendeeId: "12", stockItemId: "7" })).toEqual({
      ok: true,
      value: {
        includeKit: false,
        listingAttendeeId: 12,
        quantity: 1,
        status: "reserved",
        stockItemId: 7,
      },
    });
    expect(read({ stockItemId: "7" })).toEqual({
      error: "booking_missing",
      ok: false,
    });
    expect(read({ listingAttendeeId: "12" })).toEqual({
      error: "item_missing",
      ok: false,
    });
    expect(
      read({ listingAttendeeId: "12", quantity: "0", stockItemId: "7" }),
    ).toEqual({ error: "quantity_invalid", ok: false });
    expect(
      read({ listingAttendeeId: "12", status: "bogus", stockItemId: "7" }),
    ).toEqual({ error: "status_invalid", ok: false });
  });

  it("reads and validates single and bulk allocation transition forms", () => {
    const read = (params: Record<string, string>) =>
      readAllocationTransitionForm(new FormParams(new URLSearchParams(params)));

    expect(
      read({ allocationId: "5", event: "check_out", revision: "2" }),
    ).toEqual({
      ok: true,
      value: { event: "check_out", targets: [{ id: 5, revision: 2 }] },
    });
    expect(read({ event: "check_out", target: "5:1" })).toEqual({
      ok: true,
      value: { event: "check_out", targets: [{ id: 5, revision: 1 }] },
    });

    const multi = new URLSearchParams({ event: "return" });
    multi.append("target", "5:2");
    multi.append("target", "6:1");
    expect(readAllocationTransitionForm(new FormParams(multi))).toEqual({
      ok: true,
      value: {
        event: "return",
        targets: [
          { id: 5, revision: 2 },
          { id: 6, revision: 1 },
        ],
      },
    });

    expect(read({ event: "bad", target: "1:1" })).toEqual({
      error: "invalid_event",
      ok: false,
    });
    for (const invalid of [
      { event: "return" },
      { allocationId: "5", event: "return" },
      { event: "return", revision: "1" },
      { event: "return", target: "bad" },
      { event: "return", target: "12" },
      { event: "return", target: "a:1" },
      { event: "return", target: "5:a" },
      { event: "return", target: "0:1" },
      { event: "return", target: "5:0" },
      { event: "return", target: "1:2:3" },
    ]) {
      expect(read(invalid)).toEqual({ error: "invalid_targets", ok: false });
    }
  });
});
