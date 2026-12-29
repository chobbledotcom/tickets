import { combinePageParts, knownPart } from "#db/fill-together.ts";
import { activeListingIdsQuery } from "#db/listing-ids.ts";
import type { IdFilter } from "#db/select/expression.ts";
import { settingsRead } from "#db/settings/read.ts";
import { selectedAttributesPart } from "#features/attributes/db.ts";
import { activeHolidaysPart } from "#features/holidays/db.ts";
import { identity } from "#fp";
import { sortGroups } from "#shared/catalog-order.ts";
import { sortListings } from "#shared/sort-listings.ts";
import { loadCatalogFromScope } from "./group-liveness.ts";
import { pageLayout } from "./page-media.ts";

export const orderGalleryPart = (ids: IdFilter) =>
  combinePageParts(
    {
      attributesByListing: selectedAttributesPart("listing", ids),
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
  const date =
    order?.preloadDate === undefined
      ? (order?.date ?? null)
      : order.preloadDate;
  const details = combinePageParts(
    {
      gallery: order?.gallery
        ? orderGalleryPart(activeListingIdsQuery())
        : knownPart(null),
      holidays: activeHolidaysPart(),
    },
    identity,
  );
  const {
    capacity,
    classification,
    dateSnapshot,
    details: { gallery, holidays },
    groups: packages,
    listings,
    orderRemaining,
    pricesByGroup,
  } = await loadCatalogFromScope(
    "packages",
    () => details,
    order?.date === null ? "order" : "displayed",
    date,
  );
  return {
    capacity,
    classification,
    dateSnapshot,
    gallery,
    holidays,
    listings: sortListings(listings, holidays),
    orderRemaining,
    packageGroups: sortGroups(packages, holidays),
    pricesByGroup,
  };
};
