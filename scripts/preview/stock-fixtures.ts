import type * as v from "valibot";
import type {
  stockItemApi,
  stockLocationApi,
} from "#features/stock/api-schema.ts";
import {
  PREVIEW_ATTENDEES,
  type PreviewListingName,
} from "#scripts/preview/fixtures.ts";
import type {
  StockItemEvent,
  StockLocationEvent,
} from "#shared/stock/machines.ts";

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

const stageMicrophone = <Sku extends string>(
  sku: Sku,
  name: string,
  events: readonly StockItemEvent[] = [],
) =>
  ({
    body: {
      description: "Dynamic vocal microphone with clip.",
      height_mm: 60,
      item_kind: "primary",
      length_mm: 200,
      name,
      quantity: 1,
      sku,
      tracking_mode: "unit",
      weight_g: 320,
      width_mm: 60,
    },
    events,
    locationPath: "WH1/A/S01",
  }) as const;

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

export const PREVIEW_STOCK_POOL = { name: "Stage Microphones" } as const;

export type PreviewStockItem = {
  readonly attributeOptions?: readonly (typeof PREVIEW_STOCK_ATTRIBUTE.options)[number][];
  readonly body: Omit<
    v.InferOutput<typeof stockItemApi.createBodySchema>,
    "attribute_option_ids" | "location_id" | "pool_id"
  >;
  readonly events: readonly StockItemEvent[];
  readonly inPool?: true;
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
  stageMicrophone("MIC-01", "Stage Microphone"),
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
  { ...stageMicrophone("MIC-02", "Vocal Microphone"), inPool: true },
  {
    ...stageMicrophone("MIC-03", "Spare Microphone", ["report_damaged"]),
    inPool: true,
  },
  { ...stageMicrophone("MIC-04", "Handheld Microphone"), inPool: true },
] as const satisfies readonly PreviewStockItem[];

export type PreviewItemSku =
  (typeof PREVIEW_STOCK_ITEMS)[number]["body"]["sku"];

export const PREVIEW_HOLDS = [
  { heldFor: PREVIEW_ATTENDEES[0].name, quantity: 1, sku: "MIC-01" },
  { heldFor: "Choir rehearsal", quantity: 2, sku: "MIC-CLIP" },
  { heldFor: "Brass band", quantity: 1, sku: "MIC-CLIP" },
] as const satisfies readonly {
  heldFor: string;
  quantity: number;
  sku: PreviewItemSku;
}[];

export const PREVIEW_RESERVATION = {
  customer: PREVIEW_ATTENDEES[1],
  quantity: 1,
  sku: "MIC-04" satisfies PreviewItemSku,
} as const;

export const PREVIEW_CHECKOUT = {
  quantity: 3,
  sku: "CBL-XLR" satisfies PreviewItemSku,
} as const;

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
  { itemSku: "MIC-02", listingName: "Big Show", quantityRequired: 1 },
] as const satisfies readonly PreviewStockListing[];

export const PREVIEW_POOL_LISTING = {
  listingName: "Big Show",
  quantityRequired: 2,
} as const satisfies Pick<
  PreviewStockListing,
  "listingName" | "quantityRequired"
>;

export type PreviewStockAccessory = {
  readonly accessorySku: PreviewItemSku;
  readonly packedInsideParent: boolean;
  readonly parentSku: PreviewItemSku;
  readonly quantityRequired: number;
  readonly requiredInKit: boolean;
};

/** PA-01 needs two cables directly and eleven through the microphone.
 *  The cables on the shelf do not cover the whole kit. */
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
  {
    accessorySku: "MIC-CLIP",
    packedInsideParent: false,
    parentSku: "MIC-02",
    quantityRequired: 1,
    requiredInKit: true,
  },
] as const satisfies readonly PreviewStockAccessory[];
/* jscpd:ignore-end */
