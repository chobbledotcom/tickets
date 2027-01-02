/**
 * The multi-booking link builder on the admin listings page: what it offers,
 * where it sits, and what it leaves out.
 */

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { adminListingsPage } from "#features/dashboard/templates.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import type { ListingWithCount } from "#types";

const venueOptions = [
  { id: 101, sortOrder: 0, text: "Hall" },
  { id: 102, sortOrder: 1, text: "Field" },
];

describe("adminListingsPage multi-booking link", () => {
  beforeAll(setupAdminPageTest);

  const expectListingsPageShows = (
    listings: ListingWithCount[],
    ...expectations: string[]
  ): string =>
    expectIncludesAll(
      withOwnerRole(() => adminListingsPage(listings)),
      expectations,
    );

  const expectNoMultiBookingLink = (listings: ListingWithCount[]) => {
    assert(!expectListingsPageShows(listings).includes("Combined order link"));
  };

  const twoListings = [
    testListingWithCount({ id: 1, slug: "ab12c" }),
    testListingWithCount({ id: 2, slug: "cd34e" }),
  ];

  const twoListingsWithFields = [
    testListingWithCount({ fields: "email", id: 1, slug: "ab12c" }),
    testListingWithCount({ fields: "email,phone", id: 2, slug: "cd34e" }),
  ];

  it("does not show multi-booking section with zero listings", () => {
    expectNoMultiBookingLink([]);
  });

  it("does not show multi-booking section with one active listing", () => {
    expectNoMultiBookingLink([testListingWithCount({ id: 1, slug: "ab12c" })]);
  });

  it("shows multi-booking section with two active listings", () => {
    expectListingsPageShows(
      [
        testListingWithCount({ id: 1, name: "Listing A", slug: "ab12c" }),
        testListingWithCount({ id: 2, name: "Listing B", slug: "cd34e" }),
      ],
      "Combined order link",
      "Listing A",
      "Listing B",
    );
  });

  it("renders the builder below the deactivated listings", () => {
    const html = withOwnerRole(() =>
      adminListingsPage([
        testListingWithCount({ active: true, id: 1, slug: "ab12c" }),
        testListingWithCount({ active: true, id: 2, slug: "cd34e" }),
        testListingWithCount({ active: false, id: 3, name: "Old Show" }),
      ]),
    );
    expect(html.indexOf("Combined order link")).toBeGreaterThan(
      html.indexOf("Deactivated"),
    );
  });

  it("does not count inactive listings toward threshold", () => {
    expectNoMultiBookingLink([
      testListingWithCount({ active: true, id: 1, slug: "ab12c" }),
      testListingWithCount({ active: false, id: 2, slug: "cd34e" }),
    ]);
  });

  it("excludes inactive listings from checkboxes", () => {
    const html = expectListingsPageShows(
      [
        testListingWithCount({
          active: true,
          id: 1,
          name: "Active One",
          slug: "ab12c",
        }),
        testListingWithCount({
          active: false,
          id: 2,
          name: "Inactive",
          slug: "cd34e",
        }),
        testListingWithCount({
          active: true,
          id: 3,
          name: "Active Two",
          slug: "ef56g",
        }),
      ],
      "Active One",
      "Active Two",
    );
    assert(!html.includes('data-multi-booking-slug="cd34e"'));
  });

  it("excludes listings without standalone pages from checkboxes", () => {
    const html = withOwnerRole(() =>
      adminListingsPage(
        [
          testListingWithCount({
            active: true,
            id: 1,
            name: "Open",
            slug: "ab12c",
          }),
          testListingWithCount({
            active: true,
            id: 2,
            name: "Hidden Member",
            slug: "cd34e",
          }),
          testListingWithCount({
            active: true,
            id: 3,
            name: "Other",
            slug: "ef56g",
          }),
        ],
        undefined,
        undefined,
        new Set<number>([2]),
      ),
    );
    expectIncludesAll(html, [
      'data-multi-booking-slug="ab12c"',
      'data-multi-booking-slug="ef56g"',
    ]);
    assert(!html.includes('data-multi-booking-slug="cd34e"'));
  });

  it("renders checkboxes with slug data attributes", () => {
    expectListingsPageShows(
      twoListings,
      'data-multi-booking-slug="ab12c"',
      'data-multi-booking-slug="cd34e"',
    );
  });

  it("renders URL input with domain data attribute", () => {
    expectListingsPageShows(
      twoListings,
      'data-domain="localhost"',
      "data-multi-booking-url",
      "readonly",
      'for="multi-booking-url"',
      'id="multi-booking-url"',
    );
  });

  it("is collapsed by default via details element", () => {
    expectListingsPageShows(twoListings, "<details>", "<summary>");
  });

  it("renders embed code inputs", () => {
    expectListingsPageShows(
      twoListingsWithFields,
      "data-multi-booking-embed-script",
      "data-multi-booking-embed-iframe",
      'for="multi-booking-embed-script"',
      'for="multi-booking-embed-iframe"',
      'id="multi-booking-embed-script"',
      'id="multi-booking-embed-iframe"',
    );
  });

  it("checkboxes include data-fields attribute for embed code generation", () => {
    expectListingsPageShows(
      twoListingsWithFields,
      'data-fields="email"',
      'data-fields="email,phone"',
    );
  });

  it("keeps the builder based on every active listing while a filter narrows the table", () => {
    const venue = (optionId: number) => ({
      id: 10,
      name: "Venue",
      options: [{ attributeId: 10, id: optionId, sortOrder: 0, text: "Hall" }],
      scope: "listing" as const,
      sortOrder: 0,
    });
    const html = withOwnerRole(() =>
      adminListingsPage(
        [
          testListingWithCount({
            active: true,
            id: 1,
            name: "Hall Show",
            slug: "ab12c",
          }),
          testListingWithCount({
            active: true,
            id: 2,
            name: "Field Show",
            slug: "cd34e",
          }),
        ],
        undefined,
        {
          activeAttributeFilters: new Map([[10, 101]]),
          attributeFilters: [
            { id: 10, name: "Venue", options: venueOptions, sortOrder: 0 },
          ],
          attributesByListing: new Map([
            [1, [venue(101)]],
            [2, [venue(102)]],
          ]),
        },
      ),
    );
    // The venue filter narrows the table to the Hall listing...
    assert(!html.includes('href="/admin/listing/2"'));
    // ...but the builder still offers every active listing.
    expectIncludesAll(html, [
      'data-multi-booking-slug="ab12c"',
      'data-multi-booking-slug="cd34e"',
    ]);
  });

  it("renders the attribute bar on the listings page with the page path and fixed filters", () => {
    const html = withOwnerRole(() =>
      adminListingsPage(
        [
          testListingWithCount({
            active: true,
            id: 1,
            name: "Hall Show",
            slug: "ab12c",
          }),
        ],
        undefined,
        {
          activeAttributeFilters: new Map([[10, 101]]),
          attributeFilters: [
            {
              id: 10,
              name: "Venue & <b>Hall</b>",
              options: venueOptions,
              sortOrder: 0,
            },
          ],
          attributesByListing: new Map([[1, []]]),
        },
      ),
    );
    // The bar is labelled by the group, escapes the group name, marks the
    // active option, and links through the listings path with the active id.
    expectIncludesAll(html, [
      "Venue &amp; &lt;b&gt;Hall&lt;/b&gt;:",
      '<a href="/admin/listings">All</a>',
      "<strong><u>Hall</u></strong>",
      '<a href="/admin/listings?attribute_10=102">Field</a>',
    ]);
  });
});
