import { listingAttributes } from "#db/attributes.ts";
import { combinePageParts, knownPart } from "#db/fill-together.ts";
import { groups } from "#db/groups.ts";
import { activeHolidaysPart } from "#db/holidays.ts";
import { getAllListings } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import { sortGroups } from "#shared/catalog-order.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { sortListings } from "#shared/sort-listings.ts";
import {
  type CatalogRows,
  loadCatalog,
  packageCandidates,
} from "./group-liveness.ts";
import { pageLayout } from "./page-media.ts";

/** The order gallery and the listings API omit regular groups. */
export const loadCatalogRows = async (
  scope: "all" | "packages",
): Promise<CatalogRows> => {
  const [all, candidates] = await Promise.all([
    getAllListings(),
    scope === "packages" ? packageCandidates() : groups.getAll(),
  ]);
  return { candidates, listings: all.filter(isPublicListing) };
};

export const orderGalleryPart = (ids: number[]) =>
  combinePageParts(
    {
      attributesByListing: listingAttributes(ids),
      ...pageLayout(settingsRead.orderIntroText),
    },
    ({ attributesByListing, nav }) => ({ attributesByListing, nav }),
  );

/** Only a gallery request without a selection knows it needs the menu up front. */
export const loadPackageCatalog = async (order?: {
  gallery: boolean;
  date: string | null;
}) => {
  const rows = await loadCatalogRows("packages");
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
    details: { gallery, holidays },
    groups: packages,
    orderRemaining,
    pricesByGroup,
  } = await loadCatalog(rows, details, order?.date === null);
  return {
    capacity,
    classification,
    gallery,
    holidays,
    listings: sortListings(rows.listings, holidays),
    orderRemaining,
    packageGroups: sortGroups(packages, holidays),
    pricesByGroup,
  };
};
