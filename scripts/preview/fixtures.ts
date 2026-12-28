/**
 * The records that the preview seed creates. Black-box tests and screenshot
 * setup read the same values, so the preview and the tests describe one shop.
 */

import type * as v from "valibot";
import type { CreateGroupBody } from "#features/groups/api-schema.ts";
import type { CreateImageBodySchema } from "#features/images/api-schema.ts";
import type { CreateReviewBody } from "#features/reviews/api-schema.ts";
import type { CreateSitePageBodySchema } from "#features/site-pages/api-schema.ts";
import type { CreateListingBody } from "#shared/records/listing-body.ts";

export const PREVIEW_GROUP = {
  max_attendees: 10,
  name: "Summer Club",
} satisfies CreateGroupBody;

export const PREVIEW_LISTING = {
  description:
    "Live music, local food, and independent stalls in the Lantern Hall.",
  listing_type: "standard",
  location: "The Lantern Hall, Bristol",
  max_attendees: 5,
  name: "Big Show",
} as const satisfies CreateListingBody;

/* jscpd:ignore-start -- static data, not code */
/** Example listings seeded on the preview. The first is the primary listing
 *  linked to the group, categories, images, customers, and reviews. The second
 *  shares warehouse stock with it; the last two stay unlinked to stock. */
export const PREVIEW_LISTINGS = [
  PREVIEW_LISTING,
  {
    description:
      "Stripped-back live sets using the house sound rig in the Lantern Hall.",
    listing_type: "standard",
    location: "The Lantern Hall, Bristol",
    max_attendees: 4,
    name: "Acoustic Night",
  },
  {
    description:
      "Drop-in songwriting and stagecraft session with no gear hire needed.",
    listing_type: "standard",
    location: "The Lantern Hall, Bristol",
    max_attendees: 8,
    name: "Open Mic Workshop",
  },
  {
    description:
      "Acoustic spoken-word evening in the Lantern Hall reading room.",
    listing_type: "standard",
    location: "The Lantern Hall, Bristol",
    max_attendees: 10,
    name: "Storytelling Circle",
  },
] as const satisfies readonly CreateListingBody[];
/* jscpd:ignore-end */

export type PreviewListingName = (typeof PREVIEW_LISTINGS)[number]["name"];

/** The about page that the preview puts in the public site. */
export const PREVIEW_PAGE = {
  content:
    "We run friendly shows and club nights in Bristol. Come early, stay late.",
  name: "About Us",
  slug: "about-us",
} as const satisfies v.InferOutput<typeof CreateSitePageBodySchema>;

/** The text that the preview puts on the home page. */
export const PREVIEW_HOME = {
  content:
    "Tickets for live music, comedy, and club nights in Bristol. Choose a show and book your place.",
} as const;

export type PreviewCategory = {
  readonly description: string;
  readonly linkedToGroup: boolean;
  readonly linkedToListing: boolean;
  readonly name: string;
  readonly parent: string | null;
};

/** The top-level categories that the preview creates. */
export const PREVIEW_ROOT_CATEGORIES = [
  {
    description: "Concerts, gigs, and late-night sessions at the Lantern Hall.",
    linkedToGroup: true,
    linkedToListing: true,
    name: "Live Music",
    parent: null,
  },
  {
    description: "Small-group talks and hands-on sessions.",
    linkedToGroup: false,
    linkedToListing: false,
    name: "Workshops",
    parent: null,
  },
] as const satisfies readonly PreviewCategory[];

/** The child categories nested under top-level preview categories. */
export const PREVIEW_CHILD_CATEGORIES = [
  {
    description: "Late-night DJs and live sets in Bristol.",
    linkedToGroup: false,
    linkedToListing: true,
    name: "Club Nights",
    parent: "Live Music",
  },
] as const satisfies readonly (PreviewCategory & { readonly parent: string })[];

/** Every preview category in seed order, parents before children. */
export const PREVIEW_CATEGORIES = [
  ...PREVIEW_ROOT_CATEGORIES,
  ...PREVIEW_CHILD_CATEGORIES,
] as const;

/** Show image cards on the listings page and categories in its menu. */
export const PREVIEW_LISTINGS_PAGE = {
  content:
    "Browse upcoming shows, club nights, and workshops at the Lantern Hall.",
  listing_mode: "image",
  public_listings_mode: "submenu",
} as const;

/** The customers that the preview books on the example listing. */
export const PREVIEW_ATTENDEES = [
  { email: "buyer@example.com", name: "Ann Lee" },
  { email: "ada@example.com", name: "Ada Lovelace" },
] as const;

/** The first review that the preview links to the example listing and group. */
export const PREVIEW_REVIEW = {
  date: "2026-11-24",
  name: "Pat Reader",
  rating: 5,
  text: "A fine day.",
  url: "https://reviews.example/pat",
} satisfies Omit<CreateReviewBody, "items">;

/** The reviews that the preview links to the example listing and group. */
export const PREVIEW_REVIEWS = [
  PREVIEW_REVIEW,
  {
    date: "2026-11-24",
    name: "Linked reviewer",
    rating: 5,
    text: "A new review.",
    url: "https://example.com/reviews/1",
  },
] as const satisfies readonly Omit<CreateReviewBody, "items">[];

/** A small poster for the example listing. */
const PREVIEW_SHOW_IMAGE =
  "iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAAACXBIWXMAAAABAAAAAQBPJcTWAAABFklEQVR4nO3bMQ0CQRRFUUi2WR10FJhAwdrCAxpQgBRk0GNhp5gsuTmnnuInN6+c8/e5nuhajj6AuQSOEzhO4DiB4wSOEzhO4DiB4wSOEzhO4DiB4wSOEzhO4DiB4wSOEzhO4DiB4wSOEzhO4DiB4wSOEzhO4DiB45br43b0DUxkwXECxwkcJ3CcwHECxwkcJ3CcwHECxwkcJ3CcwHEDgT/vbd4dDLncXztfWnCcwHECxwkcJ3CcwHECxwkcJ3CcwHECxwkcJ3CcwHECxwkcJ3CcwHECxwkcJ3CcwHECxwkcJ3CcwHECxwkcJ3CcwHECxwkcJ3DcQOD9v8r5HxYcJ3CcwHECxwkcJ3CcwHECxwkcJ3CcwHE/YPEH+K5312kAAAAASUVORK5CYII=";

/** A small photo for the about page. */
const PREVIEW_ABOUT_IMAGE =
  "iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAAACXBIWXMAAAABAAAAAQBPJcTWAAABE0lEQVR4nO3bsQkCQRRFUYXtbHsyUhDWyApsxm5swdwWdoJh5XJOPMGHywvn/Pp+TnQtRx/AXALHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAccvl/jz6Biay4DiB4wSOEzhO4DiB4wSOEzhO4DiB4wSOEzhO4LiBwO/HNu8OhqzX286XFhwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRwncJzAcQLHCRw3EHj/r3L+hwXHCRwncJzAcQLHCRwncJzAcQLHCRwncNwPha0Jk/2ULQkAAAAASUVORK5CYII=";

export type PreviewImage = {
  readonly body: v.InferOutput<typeof CreateImageBodySchema>;
  readonly itemTypes: readonly ("group" | "listing" | "page" | "stock_item")[];
};

/** The images that the preview shows on the listing, group, about page, and
 *  first stock item. */
export const PREVIEW_IMAGES = [
  {
    body: {
      alt_text: "Live music at the Lantern Hall",
      content_type: "image/png",
      file: PREVIEW_SHOW_IMAGE,
      name: "Big Show poster",
    },
    itemTypes: ["listing", "stock_item"],
  },
  {
    body: {
      alt_text: "The Summer Club team",
      content_type: "image/png",
      file: PREVIEW_ABOUT_IMAGE,
      name: "About Us photo",
    },
    itemTypes: ["group", "listing", "page"],
  },
] as const satisfies readonly PreviewImage[];
