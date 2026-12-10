import {
  PREVIEW_ATTENDEES,
  PREVIEW_CATEGORIES,
  PREVIEW_IMAGES,
  PREVIEW_LISTINGS,
  PREVIEW_REVIEWS,
  PREVIEW_STOCK_ACCESSORIES,
  PREVIEW_STOCK_ATTRIBUTE,
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LISTINGS,
  PREVIEW_STOCK_LOCATIONS,
} from "#scripts/preview/fixtures.ts";
import {
  groupLinksBySku,
  planStatusTrail,
  stockLinkLine,
  warehouseRecordLine,
} from "#scripts/preview/warehouse.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/** Build the expected seed report lines for a fresh or repeat run. */
export const seedLines = (
  mode: "created" | "kept",
  overrides: Partial<{
    categories: readonly string[];
    images: readonly string[];
    listingsPage: string;
    listingTexts: readonly string[];
    pageText: string;
  }> = {},
): string[] => {
  const created = mode === "created";
  return [
    `Enabled all ${ADMIN_FEATURES.length} features.`,
    created ? "Group created." : "Group kept.",
    ...PREVIEW_LISTINGS.map((listing) => `Listing ${listing.name} ${mode}.`),
    ...(overrides.listingTexts ??
      PREVIEW_LISTINGS.map((listing) =>
        created
          ? `Listing ${listing.name} text set.`
          : `Listing ${listing.name} text kept.`,
      )),
    ...(overrides.categories ??
      PREVIEW_CATEGORIES.map(
        (category) => `Category ${category.name} ${mode}.`,
      )),
    overrides.listingsPage ??
      (created ? "Listings page set." : "Listings page kept."),
    created ? "About page created." : "About page kept.",
    overrides.pageText ??
      (created ? "About page text set." : "About page text kept."),
    created ? "Home page text set." : "Home page text kept.",
    created
      ? "Listing linked to the about page."
      : "Listing already linked to the about page.",
    ...(overrides.images ??
      PREVIEW_IMAGES.map(({ body }) =>
        created ? `Image ${body.name} linked.` : `Image ${body.name} kept.`,
      )),
    ...PREVIEW_ATTENDEES.map((person) => `Customer ${person.name} ${mode}.`),
    ...PREVIEW_REVIEWS.map((review) =>
      created
        ? `Review ${review.name} created with both links.`
        : `Review ${review.name} kept.`,
    ),
    `Attribute ${PREVIEW_STOCK_ATTRIBUTE.name} ${mode}.`,
    ...PREVIEW_STOCK_LOCATIONS.map(({ events, path }) =>
      warehouseRecordLine(
        "Location",
        path,
        created,
        events.length === 0
          ? null
          : planStatusTrail(STOCK_SYSTEM.machines.location, events).status,
      ),
    ),
    ...PREVIEW_STOCK_ITEMS.map(({ body, events }) =>
      warehouseRecordLine(
        "Stock item",
        body.sku,
        created,
        events.length === 0
          ? null
          : planStatusTrail(STOCK_SYSTEM.machines.item, events).status,
      ),
    ),
    ...[...groupLinksBySku(PREVIEW_STOCK_LISTINGS, "itemSku").values()]
      .flat()
      .map(({ itemSku, listingName }) =>
        stockLinkLine("Listing link", itemSku, listingName, created),
      ),
    ...[...groupLinksBySku(PREVIEW_STOCK_ACCESSORIES, "parentSku").values()]
      .flat()
      .map(({ accessorySku, parentSku }) =>
        stockLinkLine("Kit link", parentSku, accessorySku, created),
      ),
  ];
};
