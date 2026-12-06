import { describe, it } from "@std/testing/bdd";
import {
  listingForm,
  ownerFields,
} from "#test/ui/templates/fields/listing/owner-form.ts";
import { expectInvalid, expectValid } from "#test-utils/validation.ts";

describe("listing form pricing", () => {
  it("rejects negative unit_price", () => {
    expectInvalid("Price must be 0 or greater")(
      ownerFields(),
      listingForm({ unitPrice: "-100" }),
    );
  });

  it("rejects negative max_price and accepts valid values", () => {
    expectInvalid("Price must be 0 or greater")(
      ownerFields(),
      listingForm({ maxPrice: "-50" }),
    );
    expectValid(ownerFields(), listingForm({ maxPrice: "100.00" }));
  });

  it("rejects a blank max_price box instead of reading it as a default", () => {
    expectInvalid("Enter a maximum price. Type 0 for no maximum.")(
      ownerFields(),
      listingForm({ maxPrice: "" }),
    );
  });
});

describe("listing form count boxes", () => {
  it("rejects a blank count box instead of taking its default", () => {
    for (const [box, label] of [
      ["durationDays", "Booking duration (days)"],
      ["maximumDaysAfter", "Maximum days ahead (for daily listings)"],
      ["minimumDaysBefore", "Minimum days notice (for daily listings)"],
      ["minQuantity", "Min items per purchase"],
      ["maxQuantity", "Max items per purchase"],
    ] as const) {
      expectInvalid(`${label} is required`)(
        ownerFields(),
        listingForm({ [box]: "" }),
      );
    }
  });
});
