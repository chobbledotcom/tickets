import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { ChildAllocation } from "#db/attendee-types.ts";
import { withPaidBookingMetadata } from "#routes/public/ticket-submit/submit.ts";
import { parseQuantityPrefill } from "#routes/public/ticket-submit.ts";
import type { CheckoutIntent } from "#shared/payments.ts";
import { resolved } from "#test-utils/booking-model-fixtures.ts";

const intent: CheckoutIntent = {
  address: "",
  date: null,
  email: "buyer@example.com",
  items: [
    {
      listingId: 1,
      name: "Parent",
      quantity: 1,
      slug: "parent",
      unitPrice: 1000,
    },
  ],
  name: "Buyer",
  phone: "",
  special_instructions: "",
};

const allocation: ChildAllocation = { childId: 2, parentId: 1, qty: 1 };

describe("withPaidBookingMetadata", () => {
  it("carries non-empty child allocations", () => {
    expect(
      withPaidBookingMetadata(intent, {
        allocations: [allocation],
        foldedListingCount: 2,
        pageListingCount: 1,
        thankYouUrl: null,
      }),
    ).toEqual({ ...intent, allocations: [allocation] });
  });

  it("omits an empty child allocation list", () => {
    expect(
      withPaidBookingMetadata(intent, {
        allocations: [],
        foldedListingCount: 2,
        pageListingCount: 1,
        thankYouUrl: null,
      }),
    ).toEqual(intent);
  });

  it("carries a parent redirect only when folding added a listing", () => {
    expect(
      withPaidBookingMetadata(intent, {
        allocations: [],
        foldedListingCount: 2,
        pageListingCount: 1,
        thankYouUrl: "/thanks",
      }),
    ).toEqual({ ...intent, thankYouUrl: "/thanks" });
    expect(
      withPaidBookingMetadata(intent, {
        allocations: [],
        foldedListingCount: 1,
        pageListingCount: 1,
        thankYouUrl: "/thanks",
      }),
    ).toEqual(intent);
  });
});

describe("parseQuantityPrefill", () => {
  const listings = [resolved({ id: 7 }), resolved({ id: 8 })];

  it("reads chosen quantities and the date", () => {
    const prefill = parseQuantityPrefill(
      new Request("https://example.com/ticket/a?q_7=2&q_8=no&date=2026-09-12"),
      listings,
    );

    expect(prefill).toEqual({
      date: "2026-09-12",
      listings: new Map([[7, { quantity: 2 }]]),
    });
  });

  it("returns no prefill when the query has no valid choice", () => {
    expect(
      parseQuantityPrefill(
        new Request("https://example.com/ticket/a?q_7="),
        listings,
      ),
    ).toBe(undefined);
  });

  it("keeps a date when no quantity is chosen", () => {
    expect(
      parseQuantityPrefill(
        new Request("https://example.com/ticket/a?date=2026-09-12"),
        listings,
      ),
    ).toEqual({ date: "2026-09-12", listings: new Map() });
  });

  it("reads a promo code without case or surrounding spaces", () => {
    expect(
      parseQuantityPrefill(
        new Request("https://example.com/ticket/a?promo=%20Summer25%20"),
        listings,
      ),
    ).toEqual({ listings: new Map(), promo: "summer25" });
  });

  it("keeps the promo code beside quantities and the date", () => {
    expect(
      parseQuantityPrefill(
        new Request(
          "https://example.com/ticket/a?q_7=2&date=2026-09-12&promo=Summer25",
        ),
        listings,
      ),
    ).toEqual({
      date: "2026-09-12",
      listings: new Map([[7, { quantity: 2 }]]),
      promo: "summer25",
    });
  });

  it("ignores a promo code that is only spaces", () => {
    expect(
      parseQuantityPrefill(
        new Request("https://example.com/ticket/a?promo=%20%20"),
        listings,
      ),
    ).toBe(undefined);
  });
});
