import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  isBookedLine,
  isNoQuantityLine,
  isRetainedLine,
  resolveStatusId,
} from "#features/admin/attendee-form-model.ts";
import { validateParsedForm } from "#features/admin/attendee-form-validation.ts";
import type { AttendeeStatus } from "#features/statuses/db.ts";
import {
  line,
  parsedBase,
} from "#test/features/admin/attendee-form-model/fixtures.ts";
import { testListingWithCount } from "#test-utils/factories.ts";

describe("isBookedLine", () => {
  it("true only when quantity ≥ 1 and the listing resolves", () => {
    expect(isBookedLine(line({ quantity: 2 }))).toBe(true);
    expect(isBookedLine(line({ quantity: 0 }))).toBe(false);
    expect(isBookedLine(line({ quantity: null }))).toBe(false);
    expect(isBookedLine(line({ listing: null }))).toBe(false);
  });
});

describe("isNoQuantityLine / isRetainedLine", () => {
  it("a no-quantity line is not booked but is retained", () => {
    const noQty = line({ noQuantity: true, quantity: 0 });
    expect(isBookedLine(noQty)).toBe(false);
    expect(isNoQuantityLine(noQty)).toBe(true);
    expect(isRetainedLine(noQty)).toBe(true);
  });

  it("an unbooked line (qty 0, box unticked) is neither retained nor no-quantity", () => {
    const removed = line({ noQuantity: false, quantity: 0 });
    expect(isNoQuantityLine(removed)).toBe(false);
    expect(isRetainedLine(removed)).toBe(false);
  });

  it("a real booking is retained", () => {
    expect(isRetainedLine(line({ quantity: 2 }))).toBe(true);
  });

  it("a no-quantity tick on an unresolved listing is ignored", () => {
    expect(
      isNoQuantityLine(line({ listing: null, noQuantity: true, quantity: 0 })),
    ).toBe(false);
  });
});

describe("resolveStatusId", () => {
  const status = (id: number, isPublicDefault: boolean): AttendeeStatus => ({
    id,
    isPaidDefault: false,
    isPublicDefault,
    isReservation: false,
    name: `Status ${id}`,
    reservationAmount: "0",
    sortOrder: id,
  });

  it("keeps an explicitly chosen status", () => {
    expect(resolveStatusId(2, [status(1, true), status(2, false)])).toBe(2);
  });

  it("falls back to the public default when none is given", () => {
    expect(resolveStatusId(null, [status(1, false), status(2, true)])).toBe(2);
  });
});

describe("validateParsedForm", () => {
  it("fails when name is blank", () => {
    const result = validateParsedForm(parsedBase({ name: "" }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.attendeeError).toBe("Name is required");
  });

  it("fails when the name is too long for checkout metadata", () => {
    const result = validateParsedForm(parsedBase({ name: "n".repeat(251) }));
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.attendeeError).toBe("Name must be 250 characters or fewer");
    }
  });

  it("passes for a booked standard listing with no date", () => {
    const result = validateParsedForm(parsedBase({ lines: [line()] }));
    expect(result.valid).toBe(true);
  });

  it("fails when a booked quantity exceeds the listing max", () => {
    const result = validateParsedForm(
      parsedBase({
        lines: [
          line({
            listing: testListingWithCount({ id: 1, maxQuantity: 5 }),
            quantity: 10,
          }),
        ],
      }),
    );
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.values.lines[0]!.fault).toEqual({
        code: "qty_max",
        max: 5,
      });
    }
  });

  it("treats a 0-quantity line as not booked, not an error", () => {
    const result = validateParsedForm(
      parsedBase({ lines: [line({ quantity: 0 })] }),
    );
    expect(result.valid).toBe(true);
  });

  it("ignores an unbooked line whose listing is unknown", () => {
    const result = validateParsedForm(
      parsedBase({ lines: [line({ listing: null, quantity: 1 })] }),
    );
    expect(result.valid).toBe(true);
  });

  it("allows keeping a booked inactive listing", () => {
    const result = validateParsedForm(
      parsedBase({
        lines: [
          line({ listing: testListingWithCount({ active: false, id: 1 }) }),
        ],
      }),
    );
    expect(result.valid).toBe(true);
  });

  it("fails when a daily listing is booked but the start date is missing", () => {
    const result = validateParsedForm(
      parsedBase({
        lines: [
          line({
            listing: testListingWithCount({ id: 1, listingType: "daily" }),
          }),
        ],
        startDate: "",
      }),
    );
    expect(result.valid).toBe(false);
    assert(!result.valid);
    assertStringIncludes(result.dateError ?? "", "start date");
  });

  it("fails when a daily listing is booked and dayCount is out of range or malformed", () => {
    const result = validateParsedForm(
      parsedBase({
        dayCount: null,
        lines: [
          line({
            listing: testListingWithCount({ id: 1, listingType: "daily" }),
          }),
        ],
        startDate: "2026-03-02",
      }),
    );
    expect(result.valid).toBe(false);
    assert(!result.valid);
    assertStringIncludes(result.dateError ?? "", "Length");
  });

  it("passes a booked daily listing with a valid start date", () => {
    const result = validateParsedForm(
      parsedBase({
        lines: [
          line({
            listing: testListingWithCount({ id: 1, listingType: "daily" }),
          }),
        ],
        startDate: "2026-03-02",
      }),
    );
    expect(result.valid).toBe(true);
  });

  it("rejects a malformed email, phone, address and instructions", () => {
    expect(
      validateParsedForm(parsedBase({ email: "nope", lines: [line()] })).valid,
    ).toBe(false);
    expect(
      validateParsedForm(parsedBase({ lines: [line()], phone: "not a phone" }))
        .valid,
    ).toBe(false);
    expect(
      validateParsedForm(
        parsedBase({ address: "x".repeat(251), lines: [line()] }),
      ).valid,
    ).toBe(false);
    expect(
      validateParsedForm(
        parsedBase({ lines: [line()], special_instructions: "x".repeat(251) }),
      ).valid,
    ).toBe(false);
  });

  it("accepts well-formed optional email and phone", () => {
    const result = validateParsedForm(
      parsedBase({
        email: "jane@example.com",
        lines: [line()],
        phone: "+1 (555) 123-4567",
      }),
    );
    expect(result.valid).toBe(true);
  });
});
