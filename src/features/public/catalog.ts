import { listingAttributes } from "#db/attributes.ts";
import { combinePageParts, knownPart } from "#db/fill-together.ts";
import { activeHolidaysPart } from "#db/holidays.ts";
import { settingsRead } from "#db/settings/read.ts";
import { identity } from "#fp";
import { sortGroups } from "#shared/catalog-order.ts";
import { sortListings } from "#shared/sort-listings.ts";
import { loadCatalog, loadCatalogRows } from "./group-liveness.ts";
import { pageLayout } from "./page-media.ts";

export const orderGalleryPart = (ids: number[]) =>
  combinePageParts(
    {
      attributesByListing: listingAttributes(ids),
      ...pageLayout(settingsRead.orderIntroText),
    },
    ({ attributesByListing, nav }) => ({ attributesByListing, nav }),
  );

/** Only a gallery request without a selection knows it needs the menu up front. */
export type CatalogRequest = {
  gallery: boolean;
  date: string | null;
  preloadDate?: string | null;
};

export const loadPackageCatalog = async (order?: CatalogRequest) => {
  const rows = await loadCatalogRows("packages");
  const date =
    order?.preloadDate === undefined
      ? (order?.date ?? null)
      : order.preloadDate;
  const details = combinePageParts(
    {
      gallery: order?.gallery
        ? orderGalleryPart(rows.listings.map((listing) => listing.id))
        : knownPart(null),
      holidays: activeHolidaysPart(),
    },
    (values) => values,
  );
  const {
    capacity,
    classification,
    dateSnapshot,
    details: { gallery, holidays },
    groups: packages,
    orderRemaining,
    pricesByGroup,
  } = await loadCatalog(
    rows,
    details,
    order?.date === null ? "order" : "displayed",
    date,
  );
  return {
    capacity,
    classification,
    dateSnapshot,
    gallery,
    holidays,
    listings: sortListings(rows.listings, holidays),
    orderRemaining,
    packageGroups: sortGroups(packages, holidays),
    pricesByGroup,
  };
};
