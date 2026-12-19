/**
 * The records that the preview seed creates. Black-box tests and screenshot
 * setup read the same values, so the preview and the tests describe one shop.
 */

import type * as v from "valibot";
import type { CreateImageBodySchema } from "#shared/admin-api-images.ts";
import type { CreateReviewBody } from "#shared/admin-api-reviews.ts";
import type { CreateSitePageBodySchema } from "#shared/admin-api-site-pages.ts";
import type {
  stockItemApi,
  stockLocationApi,
} from "#shared/admin-api-stock.ts";
import type { CreateGroupBody } from "#shared/records/group-body.ts";
import type { CreateListingBody } from "#shared/records/listing-body.ts";
import type {
  StockItemEvent,
  StockLocationEvent,
} from "#shared/stock/machines.ts";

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

type LocationCreateBody = v.InferOutput<
  typeof stockLocationApi.createBodySchema
>;

/** The full slash-delimited path of a location from its code and parent. */
type LocationPath<
  Code extends string,
  Parent extends string | undefined,
> = Parent extends `${infer Prefix}`
  ? Prefix extends ""
    ? Code
    : `${Prefix}/${Code}`
  : Code;

/** Build one location fixture with its `path` derived from `code` and
 *  `parent_path`, so the path literal and body cannot drift. */
const stockLocation = <
  const Code extends string,
  const Parent extends string | undefined = undefined,
>(
  body: LocationCreateBody & {
    readonly code: Code;
    readonly parent_path?: Parent;
  },
  events: readonly StockLocationEvent[] = [],
) => ({
  body,
  events,
  path: (body.parent_path
    ? `${body.parent_path}/${body.code}`
    : body.code) as LocationPath<Code, Parent>,
});

/* jscpd:ignore-start -- static data, not code */
/** The warehouse locations that the preview creates, parent before child.
 *  Locations that move out of In use transition after items are placed. */
export const PREVIEW_STOCK_LOCATIONS = [
  stockLocation({
    code: "WH1",
    kind: "site",
    name: "Main Warehouse",
    notes: "Lantern Hall storage unit.",
  }),
  stockLocation({
    code: "A",
    kind: "zone",
    name: "Stage Gear",
    parent_path: "WH1",
  }),
  stockLocation({
    code: "S01",
    inner_height_mm: 800,
    inner_length_mm: 1200,
    inner_width_mm: 600,
    kind: "shelf",
    max_weight_g: 100_000,
    name: "Audio Shelf",
    parent_path: "WH1/A",
  }),
  stockLocation(
    {
      code: "B01",
      inner_height_mm: 400,
      inner_length_mm: 600,
      inner_width_mm: 400,
      kind: "bin",
      max_weight_g: 25_000,
      name: "Cables Bin",
      parent_path: "WH1/A",
    },
    ["mark_full"],
  ),
  stockLocation(
    {
      code: "Q01",
      kind: "bin",
      name: "Repair Bench",
      notes: "Hold broken kit until repaired.",
      parent_path: "WH1",
    },
    ["quarantine"],
  ),
  stockLocation({
    code: "VAN1",
    kind: "vehicle",
    name: "Tour Van",
    notes: "Transit van for shows.",
  }),
] as const;

export type PreviewLocationPath =
  (typeof PREVIEW_STOCK_LOCATIONS)[number]["path"];

/** The stock-scoped attribute and options that the preview assigns to stock
 *  items via the admin API. */
export const PREVIEW_STOCK_ATTRIBUTE = {
  name: "Power",
  options: ["Mains", "Battery"],
  scope: "stock",
} as const;

export type PreviewStockItem = {
  readonly attributeOptions?: readonly (typeof PREVIEW_STOCK_ATTRIBUTE.options)[number][];
  readonly body: Omit<
    v.InferOutput<typeof stockItemApi.createBodySchema>,
    "attribute_option_ids" | "location_id"
  >;
  readonly events: readonly StockItemEvent[];
  readonly locationPath: PreviewLocationPath;
};

/** The stock items that the preview creates, with status moves that build
 *  each item's history. */
export const PREVIEW_STOCK_ITEMS = [
  {
    attributeOptions: ["Mains"],
    body: {
      description: "Powered 12-inch speaker for the main stage.",
      height_mm: 620,
      item_kind: "primary",
      length_mm: 380,
      name: "PA Speaker",
      quantity: 1,
      sku: "PA-01",
      tracking_mode: "unit",
      weight_g: 18_500,
      width_mm: 360,
    },
    events: ["check_out"],
    locationPath: "WH1/A/S01",
  },
  {
    body: {
      description: "Dynamic vocal microphone with clip.",
      height_mm: 60,
      item_kind: "primary",
      length_mm: 200,
      name: "Stage Microphone",
      quantity: 1,
      sku: "MIC-01",
      tracking_mode: "unit",
      weight_g: 320,
      width_mm: 60,
    },
    events: [],
    locationPath: "WH1/A/S01",
  },
  {
    attributeOptions: ["Mains"],
    body: {
      description: "Spare power amplifier awaiting repair.",
      item_kind: "primary",
      name: "Backup Amplifier",
      quantity: 1,
      sku: "AMP-01",
      tracking_mode: "unit",
      weight_g: 9_200,
    },
    events: ["report_damaged", "start_maintenance"],
    locationPath: "WH1/A/S01",
  },
  {
    body: {
      description: "10-metre balanced stage cables.",
      height_mm: 50,
      item_kind: "accessory",
      length_mm: 240,
      name: "XLR Cable Pack",
      quantity: 12,
      sku: "CBL-XLR",
      tracking_mode: "bulk",
      weight_g: 4_800,
      width_mm: 240,
    },
    events: [],
    locationPath: "WH1/A/B01",
  },
  {
    body: {
      description: "Tripod stand packed for the next venue.",
      item_kind: "accessory",
      name: "Light Stand",
      quantity: 1,
      sku: "STND-01",
      tracking_mode: "unit",
      weight_g: 4_100,
    },
    events: ["dispatch_transfer"],
    locationPath: "VAN1",
  },
  {
    body: {
      description: "Spare clips for microphone stands.",
      item_kind: "accessory",
      name: "Microphone Clips",
      quantity: 5,
      sku: "MIC-CLIP",
      tracking_mode: "bulk",
      weight_g: 80,
    },
    events: [],
    locationPath: "WH1/A/S01",
  },
] as const satisfies readonly PreviewStockItem[];

export type PreviewItemSku =
  (typeof PREVIEW_STOCK_ITEMS)[number]["body"]["sku"];

export const PREVIEW_HOLDS = [
  { heldFor: "Choir rehearsal", quantity: 1, sku: "MIC-01" },
  { heldFor: "Choir rehearsal", quantity: 2, sku: "MIC-CLIP" },
  { heldFor: "Brass band", quantity: 1, sku: "MIC-CLIP" },
] as const satisfies readonly {
  heldFor: string;
  quantity: number;
  sku: PreviewItemSku;
}[];

export type PreviewStockListing = {
  readonly itemSku: PreviewItemSku;
  readonly listingName: PreviewListingName;
  readonly quantityRequired: number;
};

/** Listing links seeded on the preview. PA-01 and CBL-XLR each serve two
 *  listings (CBL-XLR with different needed quantities); AMP-01, STND-01,
 *  Open Mic Workshop, and Storytelling Circle stay unlinked. */
export const PREVIEW_STOCK_LISTINGS = [
  { itemSku: "PA-01", listingName: "Big Show", quantityRequired: 1 },
  { itemSku: "PA-01", listingName: "Acoustic Night", quantityRequired: 1 },
  { itemSku: "MIC-01", listingName: "Big Show", quantityRequired: 1 },
  { itemSku: "CBL-XLR", listingName: "Big Show", quantityRequired: 2 },
  { itemSku: "CBL-XLR", listingName: "Acoustic Night", quantityRequired: 4 },
] as const satisfies readonly PreviewStockListing[];

export type PreviewStockAccessory = {
  readonly accessorySku: PreviewItemSku;
  readonly packedInsideParent: boolean;
  readonly parentSku: PreviewItemSku;
  readonly quantityRequired: number;
  readonly requiredInKit: boolean;
};

/** PA-01 needs two cables directly and eleven through the microphone.
 *  The twelve cables on hand leave the kit one short. */
export const PREVIEW_STOCK_ACCESSORIES = [
  {
    accessorySku: "CBL-XLR",
    packedInsideParent: true,
    parentSku: "PA-01",
    quantityRequired: 2,
    requiredInKit: true,
  },
  {
    accessorySku: "STND-01",
    packedInsideParent: false,
    parentSku: "PA-01",
    quantityRequired: 1,
    requiredInKit: false,
  },
  {
    accessorySku: "CBL-XLR",
    packedInsideParent: false,
    parentSku: "AMP-01",
    quantityRequired: 1,
    requiredInKit: true,
  },
  {
    accessorySku: "MIC-01",
    packedInsideParent: false,
    parentSku: "PA-01",
    quantityRequired: 1,
    requiredInKit: true,
  },
  {
    accessorySku: "CBL-XLR",
    packedInsideParent: false,
    parentSku: "MIC-01",
    quantityRequired: 11,
    requiredInKit: true,
  },
  {
    accessorySku: "MIC-CLIP",
    packedInsideParent: false,
    parentSku: "MIC-01",
    quantityRequired: 1,
    requiredInKit: true,
  },
] as const satisfies readonly PreviewStockAccessory[];
/* jscpd:ignore-end */
