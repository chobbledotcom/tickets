/**
 * Tests that the API example in the documentation matches the real
 * toPublicListing() output. If the shape changes, this test fails and
 * forces an update to src/shared/admin-api-example/public-listing.ts (and thus the admin guide).
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { toPublicListing } from "#features/api/public-listing.ts";
import {
  API_AVAILABILITY_EXAMPLE_JSON,
  API_BOOK_FREE_EXAMPLE_JSON,
  API_BOOK_PAID_EXAMPLE_JSON,
  API_BOOK_REQUEST_JSON,
  API_EXAMPLE_LISTING,
  API_EXAMPLE_PUBLIC_LISTING,
  API_LIST_EXAMPLE_JSON,
  API_SINGLE_EXAMPLE_JSON,
} from "#shared/admin-api-example/public-listing.ts";

describe("API example", () => {
  it("toPublicListing output matches the documented example", () => {
    const result = toPublicListing(
      API_EXAMPLE_LISTING,
      false,
      undefined,
      undefined,
    );
    expect(result).toEqual(API_EXAMPLE_PUBLIC_LISTING);
  });

  it("example has all PublicListing keys", () => {
    const result = toPublicListing(
      API_EXAMPLE_LISTING,
      false,
      undefined,
      undefined,
    );
    const resultKeys = Object.keys(result).sort();
    const exampleKeys = Object.keys(API_EXAMPLE_PUBLIC_LISTING).sort();
    expect(exampleKeys).toEqual(resultKeys);
  });

  it("list example JSON is valid and contains the listing", () => {
    const parsed = JSON.parse(API_LIST_EXAMPLE_JSON);
    expect(parsed.listings).toHaveLength(1);
    expect(parsed.listings[0].name).toBe(API_EXAMPLE_LISTING.name);
  });

  it("the single listing example is the listing itself", () => {
    const parsed = JSON.parse(API_SINGLE_EXAMPLE_JSON);

    expect(parsed.listing.name).toBe(API_EXAMPLE_LISTING.name);
    // Dates to choose between belong to a listing sold by the day; this one is
    // standard, so the endpoint sends none.
    expect("availableDates" in parsed.listing).toBe(false);
  });

  it("availability example JSON is valid", () => {
    const parsed = JSON.parse(API_AVAILABILITY_EXAMPLE_JSON);
    expect(parsed.available).toBe(true);
  });

  it("free booking example JSON has ticketToken and ticketUrl", () => {
    const parsed = JSON.parse(API_BOOK_FREE_EXAMPLE_JSON);
    expect(typeof parsed.booking.ticketToken).toBe("string");
    expect(typeof parsed.booking.ticketUrl).toBe("string");
    // The owed amount is surfaced so integrations can collect provider-less
    // balances; a fully-paid free booking owes nothing.
    expect(parsed.booking.amountOwed).toBe(0);
  });

  it("paid booking example JSON has checkoutUrl", () => {
    const parsed = JSON.parse(API_BOOK_PAID_EXAMPLE_JSON);
    expect(typeof parsed.booking.checkoutUrl).toBe("string");
  });

  it("booking request example JSON has required fields", () => {
    const parsed = JSON.parse(API_BOOK_REQUEST_JSON);
    expect(typeof parsed.name).toBe("string");
    expect(typeof parsed.email).toBe("string");
  });
});
