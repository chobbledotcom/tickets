import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  parseAttendeeForm,
  toLedgerOrder,
} from "#routes/admin/attendee-form-model.ts";
import { validateParsedForm } from "#routes/admin/attendee-form-validation.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import { line, makeForm, parsedBase } from "./fixtures.ts";

describe("parseAttendeeForm agreed price", () => {
  test("reads a line's agreed price raw", () => {
    const parsed = parseAttendeeForm(
      makeForm({
        lineListing0: "3",
        name: "X",
        price0: "12.50",
        qty0: "2",
      }),
      new Map(),
    );
    expect(parsed.lines[0]!.priceRaw).toBe("12.50");
  });
});

describe("toLedgerOrder with an agreed price", () => {
  const listing = testListingWithCount({ id: 3, unitPrice: 900 });

  test("the operator's agreed price wins over the package override", () => {
    const parsed = parsedBase({
      lines: [
        line({
          listing,
          listingId: 3,
          packageGroupId: 4,
          packagePrice: 700,
          priceRaw: "5.00",
          quantity: 2,
        }),
      ],
    });
    const order = toLedgerOrder(parsed);
    expect(order.lines[0]!.item.unitPrice).toBe(500);
    expect(order.lines[0]!.chargedUnitAmount).toBe(500);
  });

  test("a blank price keeps the package path's override", () => {
    const parsed = parsedBase({
      lines: [
        line({ listing, listingId: 3, packageGroupId: 4, packagePrice: 700 }),
      ],
    });
    expect(toLedgerOrder(parsed).lines[0]!.item.unitPrice).toBe(700);
  });

  test("a blank price with no package falls back to the list price", () => {
    const parsed = parsedBase({
      lines: [line({ listing, listingId: 3 })],
    });
    expect(toLedgerOrder(parsed).lines[0]!.item.unitPrice).toBe(900);
  });
});

describe("money validation", () => {
  test("refuses an agreed price that is not an amount in pounds and pence", () => {
    for (const priceRaw of ["12ab", "12.505", "-5", "1,000"]) {
      for (const shape of [
        { quantity: 1 },
        { noQuantity: true, quantity: 0 },
      ]) {
        const result = validateParsedForm(
          parsedBase({ lines: [line({ listingId: 3, priceRaw, ...shape })] }),
        );
        expect(result.valid).toBe(false);
        if (!result.valid) {
          expect(result.values.lines[0]!.error).toBe(
            "Enter the agreed price as an amount such as 12.50, or leave it blank.",
          );
        }
      }
    }
  });

  test("refuses an agreed price on a row that books nothing", () => {
    for (const shape of [
      { quantity: null },
      { noQuantity: true, quantity: 0 },
    ]) {
      const result = validateParsedForm(
        parsedBase({
          lines: [line({ listingId: 3, priceRaw: "5.00", ...shape })],
        }),
      );
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.values.lines[0]!.error).toBe(
          "A price needs a quantity on the same row.",
        );
      }
    }
  });

  test("accepts an agreed price on a booked row", () => {
    const result = validateParsedForm(
      parsedBase({
        lines: [line({ listingId: 3, priceRaw: "12.50", quantity: 1 })],
      }),
    );
    expect(result.valid).toBe(true);
  });
});
