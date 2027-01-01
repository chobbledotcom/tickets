import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { ticketPageImageUrlsPart } from "#db/image-urls.ts";
import type { AttributeWithOptions } from "#features/attributes/db.ts";
import { ticketPage } from "#features/public/reservations/ticket-page.tsx";
import { FormParams } from "#shared/forms/data.ts";
import { setSavedFormData } from "#shared/forms/saved-data.ts";
import { detectIframeMode } from "#shared/request/context.ts";
import {
  bigAndSmallListings,
  evenSplitPackages,
  listingB,
  PKG_SLUG,
  pagePackage,
  registerPublicTemplateHooks,
  ticketListing,
} from "#test/ui/templates/helpers.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { hasInputWithValue } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const attributeWithOptions = (
  id: number,
  name: string,
  optionText: string,
): AttributeWithOptions => ({
  id,
  name,
  options: [{ attributeId: id, id: id * 10, sortOrder: 0, text: optionText }],
  scope: "listing",
  sortOrder: 0,
});

describe("ticketPage — packages", () => {
  beforeAll(setupAdminPageTest);
  registerPublicTemplateHooks();

  /** The two-member kit every package-section test here shares. */
  const tentAndChairListings = () => [
    ticketListing({
      id: 1,
      name: "Tent",
      slug: "tent1",
    }),
    ticketListing({
      id: 2,
      maxQuantity: 10,
      name: "Chair",
      slug: "chr12",
    }),
  ];

  it("uses group header details before the single listing details", async () => {
    const html = await withRequestContext(
      () =>
        ticketPage({
          attributesByListing: new Map([
            [1, [attributeWithOptions(3, "Format", "Outdoor")]],
          ]),
          groupDescription: "Group description",
          groupImage: {
            imageAltText: "Group image",
            imageThumbUrl: "group-thumb.webp",
            imageUrl: "group.webp",
          },
          groupName: "Group heading",
          listings: [
            ticketListing({
              description: "Listing description",
              id: 1,
              imageUrl: "listing.webp",
              name: "Listing heading",
              slug: "listing",
            }),
          ],
          slugs: ["group-page"],
        }),
      { baseUrl: "https://tickets.example" },
    );
    expectIncludesAll(html, [
      "<title>Group heading</title>",
      "<h1>Group heading</h1>",
      "<p>Group description</p>",
    ]);
    assert(!html.includes("Listing description"));
    assertStringIncludes(html, "/image/group.webp");
    assert(!html.includes("/image/listing.webp"));
    expectIncludesAll(html, [
      "Format",
      "Outdoor",
      'property="og:url" content="https://tickets.example/ticket/group-page"',
    ]);
  });

  it("keeps an intentionally empty group description", () => {
    const html = ticketPage({
      groupDescription: "",
      groupName: "Group heading",
      listings: [
        ticketListing({ description: "Listing description", name: "Listing" }),
      ],
      slugs: ["group-page"],
    });
    assert(!html.includes("Listing description"));
  });

  it("keeps an intentionally empty group name", () => {
    const html = ticketPage({
      groupName: "",
      listings: [ticketListing({ name: "Listing heading" })],
      slugs: ["group-page"],
    });
    assertStringIncludes(html, "<title>Choose items</title>");
    assert(!html.includes("<h1>Listing heading</h1>"));
  });

  it("hides the header and marks the layout in iframe mode", async () => {
    await withRequestContext(() => {
      detectIframeMode(new URL("https://example.com/?iframe=true"));
      const html = ticketPage({
        groupName: "Iframe-only heading",
        listings: [ticketListing({ name: "Listing" })],
        slugs: ["group-page"],
      });
      expectIncludesAll(html, [
        '<body class="iframe" data-page-family="public">',
        'class="page-regions public-page"',
      ]);
      assert(!html.includes("<h1>Iframe-only heading</h1>"));
    });
  });

  it("hides quantity when exactly one open listing allows one ticket", () => {
    const html = ticketPage({
      listings: [
        ticketListing({ id: 1, maxQuantity: 1, name: "Available" }),
        listingB(),
      ],
      slugs: ["available", "sold-out"],
    });
    expect(hasInputWithValue(html, "quantity1", "1")).toBe(true);
    assert(!html.includes('class="ticket-listings"'));
  });

  it("groups two open one-ticket listings", () => {
    const html = ticketPage({
      listings: [
        ticketListing({ id: 1, maxQuantity: 1, name: "First" }),
        ticketListing({ id: 2, maxQuantity: 1, name: "Second" }),
      ],
      slugs: ["first", "second"],
    });
    assertStringIncludes(
      html,
      '<fieldset class="ticket-listings"><legend>Select items</legend>',
    );
  });

  it("shows all sold out message when every listing is sold out", () => {
    const listings = [
      ticketListing({
        attendeeCount: 100,
        id: 1,
        maxAttendees: 100,
        name: "Listing A",
        slug: "ab12c",
      }),
      listingB(),
    ];
    const html = ticketPage({ listings, slugs: ["ab12c", "cd34e"] });
    assertStringIncludes(html, "Sorry, all listings are sold out.");
    assert(!html.includes("Choose items</button>"));
  });

  it("renders a package quantity selector and member rows with fixed quantities", () => {
    const listings = tentAndChairListings();
    const html = ticketPage({
      groupName: "Camp Kit",
      listings,
      packages: [pagePackage(5, [1, 2], { quantities: new Map([[2, 4]]) })],
      slugs: [PKG_SLUG],
    });
    expectIncludesAll(html, [
      'name="packageQuantity5"',
      "Number of packages",
      "Tent",
      "&times;1",
      "Chair",
      "&times;4",
    ]);
    assert(!html.includes('name="quantity1"'));
  });

  describeWithEnv(
    "ticketPage — a package description's image reference",
    { db: true },
    () => {
      it("resolves a package description's img#id reference to the image's uid URL", async () => {
        const kit = await makeImage("Kit");
        const kits = (description: string) => [
          pagePackage(5, [1, 2], {
            description,
            quantities: new Map([[2, 4]]),
          }),
          pagePackage(7, [1], { name: "Tent Bundle" }),
        ];
        await withRequestContext(async () => {
          await readTestPart(
            ticketPageImageUrlsPart({
              listings: [],
              packages: kits(`![Kit](img#${kit.id})`),
              questions: [],
              terms: null,
            }),
          );
          const html = ticketPage({
            listings: tentAndChairListings(),
            packages: kits(`![Kit](img#${kit.id})`),
            slugs: [PKG_SLUG],
          });
          assertStringIncludes(
            html,
            `<img src="/image/${kit.filename}" alt="Kit">`,
          );
          assert(!html.includes(`img#${kit.id}`));
        });
      });
    },
  );

  it("limits package day counts to the days its required child supports", () => {
    const parentA = ticketListing({
      customisableDays: true,
      dayPrices: { 1: 1000, 2: 1800 },
      durationDays: 2,
      id: 1,
      maxQuantity: 10,
      name: "Stay",
      slug: "stay1",
    });
    const parentB = ticketListing({
      customisableDays: true,
      dayPrices: { 1: 1200, 2: 2000 },
      durationDays: 2,
      id: 2,
      maxQuantity: 10,
      name: "Meals",
      slug: "meal1",
    });
    const child = ticketListing({
      durationDays: 1,
      id: 3,
      listingType: "daily",
      maxQuantity: 10,
      name: "Required child",
      slug: "child",
    });
    const html = ticketPage({
      childrenByParentId: new Map([[1, [child]]]),
      listings: [parentA, parentB, child],
      packages: [pagePackage(5, [1, 2])],
      slugs: [PKG_SLUG],
    });
    assertStringIncludes(html, '<option value="1">1 day');
    assert(!html.includes('<option value="2">2 days'));
  });

  it("restores the submitted package quantity after a validation error", async () => {
    await withRequestContext(() => {
      setSavedFormData(new FormParams({ packageQuantity5: "3" }));
      const listings = [
        ticketListing({
          id: 1,
          maxQuantity: 10,
          name: "Tent",
          slug: "tent1",
        }),
      ];
      const html = ticketPage({
        groupName: "Camp Kit",
        listings,
        packages: [pagePackage(5, [1], { quantities: new Map([[1, 1]]) })],
        slugs: [PKG_SLUG],
      });
      assertStringIncludes(html, 'value="3" selected');
    });
  });

  it("caps the package selector by the shared pool, defaulting a missing member quantity to 1", () => {
    const listings = bigAndSmallListings();
    const html = ticketPage({
      groupName: "Pool Pkg",
      listings,
      packageGroupRemainingByGroupId: new Map([[7, 4]]),
      packageMemberGroupIds: new Map([
        [1, [7, 8]],
        [2, [7]],
      ]),
      packages: [pagePackage(7, [1, 2], { quantities: new Map([[1, 2]]) })],
      slugs: [PKG_SLUG],
    });
    expectIncludesAll(html, ['name="packageQuantity7"', '<option value="1"']);
    assert(!html.includes('<option value="2"'));
  });

  it("renders a package as sold out when its cap is zero", () => {
    const listings = [
      ticketListing({
        id: 1,
        name: "Big",
        slug: "big01",
      }),
      ticketListing({
        id: 2,
        name: "Small",
        slug: "sml01",
      }),
    ];
    const html = ticketPage({
      groupName: "Drained Pkg",
      listings,
      packageGroupRemainingByGroupId: new Map([[7, 1]]),
      packageMemberGroupIds: new Map([
        [1, [7]],
        [2, [7]],
      ]),
      packages: evenSplitPackages(),
      slugs: [PKG_SLUG],
    });
    assert(!html.includes('name="packageQuantity'));
    assertStringIncludes(html, "Sorry, all listings are sold out.");
  });

  it("keeps a standalone parent's child selector when its package is sold out", () => {
    const parent = ticketListing({
      attendeeCount: 0,
      id: 1,
      maxAttendees: 100,
      maxQuantity: 5,
      name: "Tent",
      slug: "tent1",
    });
    const soldOutSibling = ticketListing({
      attendeeCount: 100,
      id: 2,
      maxAttendees: 100,
      name: "Chair",
      slug: "chr12",
    });
    const child = ticketListing({
      attendeeCount: 0,
      id: 3,
      maxAttendees: 100,
      maxQuantity: 5,
      name: "Add-on",
      slug: "add01",
    });
    const html = ticketPage({
      childDatesById: new Map(),
      childrenByParentId: new Map([[1, [child]]]),
      listings: [parent, soldOutSibling, child],
      packages: [pagePackage(5, [1, 2], { name: "Camp Kit" })],
      slugs: [PKG_SLUG, "tent1"],
    });
    expectIncludesAll(html, [
      'class="ticket-package sold-out"',
      'name="quantity1"',
      'data-parent-id="1"',
    ]);
  });

  it("caps the package by a SECOND capped group the members share", () => {
    const listings = bigAndSmallListings();
    const html = ticketPage({
      groupName: "Shared Pool Pkg",
      listings,
      packageGroupRemainingByGroupId: new Map([
        [7, 10],
        [9, 2],
      ]),
      packageMemberGroupIds: new Map([
        [1, [7, 9]],
        [2, [7, 9]],
      ]),
      packages: evenSplitPackages(),
      slugs: [PKG_SLUG],
    });
    expectIncludesAll(html, ['name="packageQuantity7"', '<option value="1"']);
    assert(!html.includes('<option value="2"'));
  });

  it("hides member rows when the package hides its listings", () => {
    const listings = [
      ticketListing({
        id: 1,
        name: "SecretItem",
        slug: "sec12",
      }),
    ];
    const html = ticketPage({
      groupName: "Hidden Bundle",
      listings,
      packages: [pagePackage(5, [1], { hideListings: true })],
      slugs: [PKG_SLUG],
    });
    expectIncludesAll(html, ['name="packageQuantity5"', "Hidden Bundle"]);
    assert(!html.includes("SecretItem"));
  });

  it("renders attributes on package member rows", () => {
    const listings = bigAndSmallListings();
    const html = ticketPage({
      attributesByListing: new Map([
        [1, [attributeWithOptions(3, "Format", "Outdoor")]],
      ]),
      groupName: "Camp Kit",
      listings,
      packages: [pagePackage(5, [1, 2], { quantities: new Map([[2, 1]]) })],
      slugs: [PKG_SLUG],
    });
    expectIncludesAll(html, ["Format", "Outdoor"]);
  });

  it("renders attributes on package sections alongside standalone rows", () => {
    const listings = bigAndSmallListings();
    const html = ticketPage({
      attributesByListing: new Map([
        [1, [attributeWithOptions(3, "Level", "Beginner")]],
        [2, [attributeWithOptions(4, "Level", "Advanced")]],
      ]),
      listings,
      packages: [pagePackage(5, [1, 2])],
      slugs: [PKG_SLUG, "big01", "sml01"],
    });
    expectIncludesAll(html, ["Beginner", "Advanced"]);
  });
});
