import { expect } from "@std/expect";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_CATEGORIES,
  PREVIEW_IMAGES,
  PREVIEW_LISTINGS,
  PREVIEW_REVIEWS,
} from "#scripts/preview/fixtures.ts";
import {
  PREVIEW_CHECKOUT,
  PREVIEW_POOL_LISTING,
  PREVIEW_RESERVATION,
  PREVIEW_STOCK_ACCESSORIES,
  PREVIEW_STOCK_ATTRIBUTE,
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LISTINGS,
  PREVIEW_STOCK_LOCATIONS,
  PREVIEW_STOCK_POOL,
} from "#scripts/preview/stock-fixtures.ts";
import {
  groupLinksBySku,
  stockLinkLine,
} from "#scripts/preview/stock-links.ts";
import {
  planStatusTrail,
  warehouseRecordLine,
} from "#scripts/preview/warehouse.ts";
import { serviceExamples } from "#shared/admin-api-example/service-fixtures.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { itemAt } from "#shared/required-value.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { AnyRow } from "./fake-seed-rows.ts";

export const expectPreviewLoans = (site: {
  attendees: AnyRow[];
  items: AnyRow[];
  reservations: readonly unknown[];
}) => {
  const order = itemAt(site.attendees, 1, PREVIEW_RESERVATION.customer.name);
  const claim = (sku: string, quantity: number, status: string) =>
    expect.objectContaining({
      listing_attendee_id: order.id + 100,
      quantity,
      status,
      stock_item_id: site.items.find((item) => item.sku === sku)?.id,
    });
  expect(site.reservations).toEqual([
    claim(PREVIEW_RESERVATION.sku, 1, "reserved"),
    claim(PREVIEW_CHECKOUT.sku, 3, "checked_out"),
  ]);
};

/** Verify warehouse statuses, attribute scope/options, and item selections. */
export const expectWarehouseStatuses = (site: {
  attributes: AnyRow[];
  items: AnyRow[];
  locations: AnyRow[];
}) => {
  expect(site.locations.map((loc) => [loc.path, loc.status])).toEqual(
    PREVIEW_STOCK_LOCATIONS.map(({ events, path }) => [
      path,
      planStatusTrail(STOCK_SYSTEM.machines.location, events).status,
    ]),
  );
  expect(site.items.map((item) => [item.sku, item.status])).toEqual(
    PREVIEW_STOCK_ITEMS.map(({ body, events }) => [
      body.sku,
      planStatusTrail(STOCK_SYSTEM.machines.item, events).status,
    ]),
  );
  const stockAttr = site.attributes.find(
    (attr) => attr.name === PREVIEW_STOCK_ATTRIBUTE.name,
  );
  expect(stockAttr).toMatchObject({ scope: PREVIEW_STOCK_ATTRIBUTE.scope });
  const options = (stockAttr as AnyRow).options as {
    id: number;
    text: string;
  }[];
  expect(options.map((opt) => opt.text)).toEqual([
    ...PREVIEW_STOCK_ATTRIBUTE.options,
  ]);
  const idByText = new Map(options.map((opt) => [opt.text, opt.id]));
  expect(
    site.items.map((item) => [item.sku, item.attribute_option_ids]),
  ).toEqual(
    PREVIEW_STOCK_ITEMS.map((spec) => [
      spec.body.sku,
      ("attributeOptions" in spec ? spec.attributeOptions : []).map((text) =>
        idByText.get(text),
      ),
    ]),
  );
};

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
    warehouseRecordLine("Stock pool", PREVIEW_STOCK_POOL.name, created, null),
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
    stockLinkLine(
      "Listing link",
      PREVIEW_STOCK_POOL.name,
      PREVIEW_POOL_LISTING.listingName,
      created,
    ),
    ...[...groupLinksBySku(PREVIEW_STOCK_ACCESSORIES, "parentSku").values()]
      .flat()
      .map(({ accessorySku, parentSku }) =>
        stockLinkLine("Kit link", parentSku, accessorySku, created),
      ),
    ...serviceExamples(2).flatMap(({ event, costs }) => [
      `Service event ${event.name} ${mode}.`,
      ...costs(1).map(
        ({ memo }) => `Service cost ${memo} ${created ? "recorded" : "kept"}.`,
      ),
    ]),
  ];
};
