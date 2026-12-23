import { groups } from "#db/groups.ts";
import { activeHolidaysPart } from "#db/holidays.ts";
import { getAllListings } from "#db/listings/records.ts";
import { sortGroups } from "#shared/catalog-order.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { sortListings } from "#shared/sort-listings.ts";
import {
  type CatalogRows,
  packageCandidates,
  startCatalog,
} from "./group-liveness.ts";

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

/** Keep selection and live availability independent of gallery-only reads. */
export const loadPackageCatalog = async () => {
  const rows = await loadCatalogRows("packages");
  const {
    decision,
    details: holidays,
    pricesByGroup,
  } = await startCatalog(rows, activeHolidaysPart());
  const listings = sortListings(rows.listings, holidays);
  const { classification, groups: packages } = await decision;
  return {
    classification,
    holidays,
    listings,
    packageGroups: sortGroups(packages, holidays),
    pricesByGroup,
  };
};
