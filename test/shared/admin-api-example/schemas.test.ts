/**
 * The documentation checks are only worth anything if the shapes they measure
 * against refuse what the endpoints cannot send. These break a documented body
 * on purpose and expect the refusal.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { SitePageRowSchema } from "#shared/admin-api-site-pages.ts";
import {
  AdminGroupSchema,
  PackageBookRequestSchema,
  PackageResponseSchema,
  PublicListingDetailSchema,
  PublicListingSchema,
} from "#test-utils/api-schemas.ts";
import {
  ADMIN_API_ENDPOINTS,
  documented,
  PUBLIC_API_ENDPOINTS,
} from "./helpers.ts";

const listing = () =>
  JSON.parse(documented(PUBLIC_API_ENDPOINTS, "GET", "/api/listings").response)
    .listings[0];

const bundle = () =>
  JSON.parse(
    documented(PUBLIC_API_ENDPOINTS, "GET", "/api/packages/:slug").response,
  ).package;

/** Break a documented body the given way and expect the shape to refuse it. */
const expectRefused = (schema: v.GenericSchema, broken: unknown): void => {
  expect(() => v.parse(schema, broken)).toThrow();
};

/** The same body, whole, is expected to pass — so a refusal above is the rule
 * biting rather than the example being wrong to begin with. */
const expectAccepted = (schema: v.GenericSchema, whole: unknown): void => {
  expect(() => v.parse(schema, whole)).not.toThrow();
};

/** The documented bundle, sold by the day instead of at one price. */
const bundlePricedByDay = (dayCounts: unknown) => {
  const { priceMinor: _, ...rest } = bundle();
  return { ...rest, dayCounts };
};

/** A package group as the admin API answers with it, with one member. */
const packageGroup = (member: unknown) => ({
  description: "",
  hidden: false,
  hide_package_listings: false,
  id: 3,
  is_package: true,
  max_attendees: 50,
  name: "Camping Weekend",
  package_members: [member],
  scan_checks_in_all_listings: false,
  show_hidden_listings: true,
  slug: "camping-weekend",
  terms_and_conditions: "",
});

const pricedMember = { listing_id: 7, price: 2500, quantity: 1 };

describe("the shapes the documentation is measured against", () => {
  it("requires the viewer, currency and every field feature on the listing list", () => {
    const { response } = documented(
      ADMIN_API_ENDPOINTS,
      "GET",
      "/api/admin/listings",
    );
    const schema = ADMIN_API_RESOURCES.listings.listSchema;
    const answer = v.parse(schema, JSON.parse(response));
    expect(answer.admin_level).toBe("owner");
    expectRefused(schema, { ...answer, admin_level: "unknown" });
    expectRefused(schema, { ...answer, currency: 42 });
    expectRefused(schema, { ...answer, features: { attributes: true } });
    expectRefused(schema, {
      ...answer,
      features: { ...answer.features, logistics: "false" },
    });
  });

  it("accepts fixed site-page rows that omit id and parent", () => {
    expectAccepted(SitePageRowSchema, { content: "Hello", name: "home" });
  });

  it("a date nobody could book is not a date", () => {
    expectRefused(PublicListingSchema, {
      ...listing(),
      availableDates: ["20 Aug"],
    });
  });

  it("an add-on's dates are read as strictly as its parent's", () => {
    expectRefused(PublicListingDetailSchema, {
      ...listing(),
      children: [{ ...listing(), availableDates: ["20 Aug"] }],
    });
  });

  it("a listing sold by the unit has no day prices", () => {
    expectRefused(PublicListingSchema, {
      ...listing(),
      customisableDays: false,
      dayPrices: { 1: 1000 },
    });
  });

  it("a listing sold by the day always prices its days", () => {
    const daily = { ...listing(), customisableDays: true };
    delete daily.dayPrices;

    expectRefused(PublicListingSchema, daily);
  });

  it("a day's price is money, in whole pennies", () => {
    const daily = { ...listing(), customisableDays: true };

    expectAccepted(PublicListingSchema, { ...daily, dayPrices: { 1: 1000 } });
    expectRefused(PublicListingSchema, { ...daily, dayPrices: { 1: -1 } });
    expectRefused(PublicListingSchema, { ...daily, dayPrices: { 1: 10.5 } });
  });

  it("a day price is for a real number of days", () => {
    const daily = { ...listing(), customisableDays: true };

    expectRefused(PublicListingSchema, { ...daily, dayPrices: { 0: 1000 } });
    expectRefused(PublicListingSchema, {
      ...daily,
      dayPrices: { "1.5": 1000 },
    });
    expectRefused(PublicListingSchema, {
      ...daily,
      dayPrices: { unknown: 1000 },
    });
  });

  it("browsing never carries the dates a listing is free on", () => {
    const dates = { availableDates: ["2025-08-20"] };

    expectRefused(PublicListingSchema, { ...listing(), ...dates });
    expectRefused(PublicListingSchema, {
      ...listing(),
      ...dates,
      listingType: "daily",
    });
  });

  it("a listing on its own page carries dates when it is sold by the day", () => {
    const daily = { ...listing(), listingType: "daily" };

    expectAccepted(PublicListingDetailSchema, {
      ...daily,
      availableDates: ["2025-08-20"],
    });
    // Sold by the day, but the dates are missing.
    expectRefused(PublicListingDetailSchema, daily);
    // Not sold by the day, yet carrying dates.
    expectRefused(PublicListingDetailSchema, {
      ...listing(),
      availableDates: ["2025-08-20"],
    });
  });

  it("a bundle may publish an add-on nobody can book right now", () => {
    // The endpoint publishes every active add-on, so a sold-out one appears
    // beside its siblings and the bundle stays on sale through them.
    const pkg = bundle();
    const [member] = pkg.members;
    const [child] = member.children;

    expectAccepted(PackageResponseSchema, {
      ...pkg,
      members: [
        {
          ...member,
          children: [{ ...child, isSoldOut: true, maxPurchasable: 0 }],
        },
        ...pkg.members.slice(1),
      ],
    });
  });

  it("a bundle prices each length once", () => {
    expectAccepted(
      PackageResponseSchema,
      bundlePricedByDay([
        { days: 2, priceMinor: 5500 },
        { days: 3, priceMinor: 7500 },
      ]),
    );
    expectRefused(
      PackageResponseSchema,
      bundlePricedByDay([
        { days: 2, priceMinor: 5500 },
        { days: 2, priceMinor: 7500 },
      ]),
    );
  });

  it("a package group names each of its members once", () => {
    const second = { ...pricedMember, listing_id: 8 };

    expectAccepted(AdminGroupSchema, {
      ...packageGroup(pricedMember),
      package_members: [pricedMember, second],
    });
    expectRefused(AdminGroupSchema, {
      ...packageGroup(pricedMember),
      package_members: [pricedMember, { ...pricedMember, quantity: 2 }],
    });
  });

  it("a listing on its own page offers each of its dates once", () => {
    expectRefused(PublicListingDetailSchema, {
      ...listing(),
      availableDates: ["2025-08-20", "2025-08-20"],
      listingType: "daily",
    });
  });

  it("a booking may spell its length of stay in digits", () => {
    const booking = JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "POST", "/api/packages/:slug/book")
        .request!,
    );

    expectAccepted(PackageBookRequestSchema, { ...booking, dayCount: "2" });
  });

  it("a member with no repriced spans leaves them out", () => {
    expectAccepted(AdminGroupSchema, packageGroup(pricedMember));
    expectAccepted(
      AdminGroupSchema,
      packageGroup({ ...pricedMember, day_prices: { 2: 4000 } }),
    );
    expectRefused(
      AdminGroupSchema,
      packageGroup({ ...pricedMember, day_prices: {} }),
    );
  });

  it("a bundle asks its questions the one way the endpoint merges them", () => {
    const pkg = bundle();

    // Out of the order the merge emits, and a name it does not know.
    expectRefused(PackageResponseSchema, { ...pkg, fields: "phone,email" });
    expectRefused(PackageResponseSchema, { ...pkg, fields: "bogus" });
  });

  it("a bundle offers each of its dates once", () => {
    expectRefused(PackageResponseSchema, {
      ...bundle(),
      availableDates: ["2025-08-20", "2025-08-20"],
    });
  });

  it("a booking must say how many bundles it takes", () => {
    const booking = JSON.parse(
      documented(PUBLIC_API_ENDPOINTS, "POST", "/api/packages/:slug/book")
        .request!,
    );
    const { quantity: _ordered, ...unstated } = booking;

    // The endpoint answers "Quantity is required" to a booking without one.
    // A digit string spells a number.
    expectRefused(PackageBookRequestSchema, unstated);
    expectAccepted(PackageBookRequestSchema, { ...booking, quantity: "2" });
  });

  it("a bundle names each of its parts once", () => {
    const pkg = bundle();

    expectRefused(PackageResponseSchema, {
      ...pkg,
      members: [...pkg.members, pkg.members[0]],
    });
  });
});
