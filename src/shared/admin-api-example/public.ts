/**
 * The public API's documented endpoints: browsing listings, booking one, and
 * the package bundles a caller can book whole.
 */

import * as v from "valibot";
import type {
  PublicCategoryDetail,
  PublicCategorySummary,
} from "#routes/api/categories.ts";
import type { PublicListing } from "#routes/api/public-listing.ts";
import {
  LISTING_BOOKING_FIELDS,
  PACKAGE_BOOKING_FIELDS,
  PackageChildrenSchema,
} from "#routes/api/request-schemas.ts";
import type { EnabledFeatures } from "#shared/admin-features.ts";
import {
  API_AVAILABILITY_EXAMPLE_JSON,
  API_BOOK_PAID_EXAMPLE_JSON,
  API_EXAMPLE_PACKAGE,
  API_EXAMPLE_PUBLIC_LISTING,
  API_LIST_EXAMPLE_JSON,
  API_SINGLE_EXAMPLE_JSON,
} from "#shared/api-example.ts";
import { type EndpointDoc, json } from "./endpoint-doc.ts";
import { type ExtraField, extraFieldDocs } from "./field-docs.ts";
import { CATEGORY_DOCS } from "./records.ts";

/** The add-on offered under the example package's "Tent Pitch" member. A member
 * that offers a child is published with it, so the booking example can choose
 * it by slug. */
const PACKAGE_EXAMPLE_CHILD = {
  canPayMore: false,
  customisableDays: false,
  date: null,
  description: "A duvet and pillows for the tent.",
  fields: "email",
  imageAltText: null,
  imageUrl: null,
  isClosed: false,
  isSoldOut: false,
  listingType: "standard",
  location: null,
  maxPrice: 1200,
  maxPurchasable: 5,
  name: "Extra Bedding",
  nonTransferable: false,
  purchaseOnly: false,
  slug: "extra-bedding",
  unitPrice: 1200,
} satisfies PublicListing;

/** The package-book example's `children`, parsed through the LIVE request
 * schema ({@link PackageChildrenSchema}), so an example of the wrong shape is
 * a build-time error. Whether the slugs name anything the package really
 * offers is checked by the documentation tests, not here. */
const PACKAGE_BOOK_CHILDREN_EXAMPLE = v.parse(PackageChildrenSchema, [
  { parent: "tent-pitch", quantity: 1, slug: "extra-bedding" },
]);

/** The field rows of a public booking body. A booking has no update. */
const bookingFields = (fields: Record<string, ExtraField>) =>
  extraFieldDocs(fields).create;

const PUBLIC_CATEGORY_CHILD = {
  description: "Watercolour and sketching sessions.",
  name: "Painting",
  slug: "painting",
  url: "/category/painting",
};

const PUBLIC_CATEGORY_BASE = {
  description: CATEGORY_DOCS.example.description,
  name: CATEGORY_DOCS.example.name,
  parentSlug: null,
  slug: CATEGORY_DOCS.example.slug,
  url: `/category/${CATEGORY_DOCS.example.slug}`,
};

const PUBLIC_CATEGORY_EXAMPLE: PublicCategorySummary = {
  ...PUBLIC_CATEGORY_BASE,
  depth: 0,
};

const PUBLIC_CATEGORY_DETAIL_EXAMPLE: PublicCategoryDetail = {
  ...PUBLIC_CATEGORY_BASE,
  children: [PUBLIC_CATEGORY_CHILD],
  groups: [
    {
      description: "Weekend workshop bundle.",
      name: "Studio Weekend",
      slug: "studio-weekend",
      url: "/ticket/studio-weekend",
    },
  ],
  listings: [API_EXAMPLE_PUBLIC_LISTING],
};

const PUBLIC_CATEGORY_ENDPOINTS: EndpointDoc[] = [
  {
    description:
      "List all categories in tree order (requires Categories feature)",
    method: "GET",
    path: "/api/categories",
    response: json({
      categories: [
        PUBLIC_CATEGORY_EXAMPLE,
        {
          ...PUBLIC_CATEGORY_CHILD,
          depth: 1,
          parentSlug: PUBLIC_CATEGORY_EXAMPLE.slug,
        },
      ],
    }),
  },
  {
    description:
      "Get a single category by slug with its child categories and public listings (requires Categories feature)",
    method: "GET",
    path: "/api/categories/:slug",
    response: json({ category: PUBLIC_CATEGORY_DETAIL_EXAMPLE }),
  },
];

const bookingDescription = (details: string, conflict: string): string =>
  `${details} The name is always required. The contact settings decide which of email, phone, address and special_instructions you must send. Send customPrice in major units, including for add-ons. The API returns 400 for malformed JSON, 404 for an unknown slug and 405 for the wrong method. ${conflict} It returns 415 for a content type other than application/json and 422 for invalid fields. It returns 429 for too many attempts and 502 if checkout fails.`;

/* jscpd:ignore-start -- static public API documentation examples */
const CORE_PUBLIC_API_ENDPOINTS: EndpointDoc[] = [
  {
    description: "List all active, non-hidden listings",
    method: "GET",
    path: "/api/listings",
    response: API_LIST_EXAMPLE_JSON,
  },
  {
    description: "Get a single listing by slug",
    method: "GET",
    path: "/api/listings/:slug",
    response: API_SINGLE_EXAMPLE_JSON,
  },
  {
    description:
      "Check if spots are available (optional query: quantity, date)",
    method: "GET",
    path: "/api/listings/:slug/availability",
    response: API_AVAILABILITY_EXAMPLE_JSON,
  },
  /* jscpd:ignore-end */
  {
    description: bookingDescription(
      "Create a booking. A listing booked per date also needs date.",
      "The API returns 409 for too few places or if registration is closed.",
    ),
    fields: bookingFields(LISTING_BOOKING_FIELDS),
    method: "POST",
    path: "/api/listings/:slug/book",
    request: json({
      email: "alice@example.com",
      name: "Alice Smith",
      quantity: 2,
    }),
    // The listing has a price, so booking it answers with somewhere to pay.
    response: API_BOOK_PAID_EXAMPLE_JSON,
  },
  {
    description:
      "Get a package bundle by slug: its whole-bundle price (per day count for customisable-days bundles), capacity, dates, and members with their required children",
    method: "GET",
    path: "/api/packages/:slug",
    response: json({
      package: {
        ...API_EXAMPLE_PACKAGE,
        fields: "email,phone",
        maxPurchasable: 5,
        members: [
          {
            // The add-on the booking example below chooses for this member.
            children: [PACKAGE_EXAMPLE_CHILD],
            name: "Tent Pitch",
            quantity: 1,
            slug: "tent-pitch",
          },
          { name: "Firepit", quantity: 1, slug: "firepit" },
        ],
        minimum: 1,
        priceMinor: 5500,
      },
    }),
  },
  {
    description: bookingDescription(
      "Book whole package bundles. Send date for dated bundles and dayCount for customisable ones. Use children to choose each member's add-ons.",
      "The API returns 409 for too few places. Packages with hidden members return a generic 422 for conflicts too.",
    ),
    fields: bookingFields(PACKAGE_BOOKING_FIELDS),
    method: "POST",
    path: "/api/packages/:slug/book",
    request: json({
      children: PACKAGE_BOOK_CHILDREN_EXAMPLE,
      email: "alice@example.com",
      name: "Alice Smith",
      // The package asks for email and phone, so a booking must give both.
      phone: "+447700900123",
      quantity: 1,
    }),
    // The bundle costs money, so booking it answers with somewhere to pay.
    response: API_BOOK_PAID_EXAMPLE_JSON,
  },
];

/** The public API endpoints shown for one site's enabled features. */
export const publicApiEndpoints = (
  features: Pick<EnabledFeatures, "categories">,
): EndpointDoc[] => [
  ...CORE_PUBLIC_API_ENDPOINTS,
  ...(features.categories ? PUBLIC_CATEGORY_ENDPOINTS : []),
];
