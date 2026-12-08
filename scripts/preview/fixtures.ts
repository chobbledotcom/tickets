/**
 * The records that the preview seed creates. Black-box tests and screenshot
 * setup read the same values, so the preview and the tests describe one shop.
 */

import type * as v from "valibot";
import type { CreateImageBodySchema } from "#shared/admin-api-images.ts";
import type { CreateReviewBody } from "#shared/admin-api-reviews.ts";
import type { CreateSitePageBodySchema } from "#shared/admin-api-site-pages.ts";
import type { CreateGroupBody } from "#shared/records/group-body.ts";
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
} satisfies CreateListingBody;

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
  readonly itemTypes: readonly ("listing" | "page")[];
};

/** The images that the preview shows on the listing and about page. */
export const PREVIEW_IMAGES = [
  {
    body: {
      alt_text: "Live music at the Lantern Hall",
      content_type: "image/png",
      file: PREVIEW_SHOW_IMAGE,
      name: "Big Show poster",
    },
    itemTypes: ["listing"],
  },
  {
    body: {
      alt_text: "The Summer Club team",
      content_type: "image/png",
      file: PREVIEW_ABOUT_IMAGE,
      name: "About Us photo",
    },
    itemTypes: ["listing", "page"],
  },
] as const satisfies readonly PreviewImage[];
