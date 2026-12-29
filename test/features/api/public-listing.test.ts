import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { buildTicketListing } from "#booking/model.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import { resolvedToPublicListing } from "#features/api/public-listing.ts";
import type { ListingWithCount } from "#types";

const listing = (overrides: Partial<ListingWithCount> = {}): ListingWithCount =>
  ({
    active: true,
    assignBuiltSite: false,
    attendeeCount: 0,
    bookableAlone: false,
    bookableDays: [],
    canPayMore: false,
    customisableDays: false,
    date: "",
    dayPrices: {},
    description: "",
    durationDays: 1,
    fields: "email",
    hidden: false,
    id: 1,
    imageAltText: "",
    imageUrl: "",
    initialSiteMonths: 0,
    listingType: "standard",
    location: "",
    maxAttendees: 100,
    maxPrice: 10000,
    maxQuantity: 5,
    monthsPerUnit: 0,
    name: "Gala",
    nonTransferable: false,
    purchaseOnly: false,
    slug: "gala",
    slugIndex: "gala" as BlindIndex,
    thankYouUrl: "",
    ticketsCount: 0,
    unitPrice: 1000,
    ...overrides,
  }) as ListingWithCount;

const resolved = (overrides: Partial<ListingWithCount> = {}) =>
  buildTicketListing(listing(overrides), false, undefined);

describe("resolvedToPublicListing built-site fields", () => {
  it("a built-site plan's response names no built-site fields", () => {
    const result = resolvedToPublicListing(
      resolved({ assignBuiltSite: true, initialSiteMonths: 3 }),
      undefined,
    );
    expect(Object.hasOwn(result, "assignBuiltSite")).toBe(false);
    expect(Object.hasOwn(result, "initialSiteMonths")).toBe(false);
  });
});

describe("resolvedToPublicListing boundary values", () => {
  it("renders an empty date, location, and image as null", () => {
    const result = resolvedToPublicListing(resolved(), undefined);
    expect(result.date).toBeNull();
    expect(result.imageUrl).toBeNull();
    expect(result.imageAltText).toBeNull();
    expect(result.location).toBeNull();
  });

  it("keeps a set date, location, and image value", () => {
    const result = resolvedToPublicListing(
      resolved({
        date: "2026-06-01",
        imageAltText: "A poster",
        imageUrl: "poster.webp",
        location: "Village Hall",
      }),
      undefined,
    );
    expect(result.date).toBe("2026-06-01");
    expect(result.imageUrl).toBe("poster.webp");
    expect(result.imageAltText).toBe("A poster");
    expect(result.location).toBe("Village Hall");
  });
});
