/**
 * The listing cards and daily date filter for public discovery pages.
 * Each card carries group capacity, sold-out projection, and selected
 * attributes. Both /listings and category pages read this shape.
 */

import { getSelectedAttributesForListings } from "#db/attributes.ts";
import type { Holiday } from "#db/holidays.ts";
import { settingsRead } from "#db/settings/read.ts";
import { parseIsoDateParam } from "#shared/dates.ts";
import { CATALOG_DATE_FIELD } from "#shared/public-pages.ts";
import {
  childCardState,
  type DailyDateFilter,
} from "#templates/public/listing-cards.tsx";
import type { GroupWithMembers, ListingWithCount } from "#types";
import { applyParentSoldOut, classifyForDiscovery } from "./discovery.ts";
import {
  addCatalogPageImageUrls,
  loadGroupCardImages,
  soldOutPackageIds,
} from "./group-liveness.ts";
import { loadDailyDateAvailability } from "./listing-date-availability.ts";
import { buildTicketListingsWithGroupCapacity } from "./ticket-listings.ts";

const buildPublicListingCards = async (listings: ListingWithCount[]) => {
  const [classification, ticketListings, attributesByListing] =
    await Promise.all([
      classifyForDiscovery(listings),
      buildTicketListingsWithGroupCapacity(listings),
      getSelectedAttributesForListings(listings.map((listing) => listing.id)),
    ]);
  return {
    attributesByListing,
    childStateOf: childCardState(
      classification.nonStandaloneChildIds,
      classification.addOnChildIds,
    ),
    listings: applyParentSoldOut(ticketListings, classification),
  };
};

type LoadHolidays = () => Promise<readonly Holiday[]> | readonly Holiday[];

/** Resolve the `?date=` availability snapshot for a public discovery page.
 *  Present whenever daily cards are on the page so the form renders and
 *  invites a date. */
const loadPublicDateFilter = async (
  request: Request,
  listings: readonly ListingWithCount[],
  loadHolidays: LoadHolidays,
  publicGroups: readonly GroupWithMembers[],
): Promise<{
  dateFilter: DailyDateFilter | null;
  requestedDate: string | null;
  unavailableOnDate: ReadonlySet<number>;
}> => {
  const requestedDate = parseIsoDateParam(
    new URL(request.url).searchParams.get(CATALOG_DATE_FIELD),
  );
  const dailyListings = listings.filter((e) => e.listingType === "daily");
  const unavailableOnDate =
    requestedDate === null
      ? new Set<number>()
      : await loadDailyDateAvailability(
          [
            ...dailyListings,
            ...publicGroups.flatMap(({ group, members }) =>
              group.isPackage
                ? members.filter((member) => member.listingType === "daily")
                : [],
            ),
          ],
          requestedDate,
          await loadHolidays(),
        );
  const dateFilter =
    dailyListings.length > 0
      ? { date: requestedDate, unavailableIds: unavailableOnDate }
      : null;
  return { dateFilter, requestedDate, unavailableOnDate };
};

/** The listings page and category pages show the same capacity, dates and images. */
export const loadCatalogPageCards = async (
  request: Request,
  rows: ListingWithCount[],
  publicGroups: readonly GroupWithMembers[],
  loadHolidays: LoadHolidays,
  intro: string | null,
) => {
  const groups = publicGroups.map(({ group }) => group);
  const galleryView = settingsRead.listingMode === "image";
  const [cards, dates, images] = await Promise.all([
    buildPublicListingCards(rows),
    loadPublicDateFilter(request, rows, loadHolidays, publicGroups),
    loadGroupCardImages(galleryView, groups),
    addCatalogPageImageUrls(rows, groups, intro),
  ]);
  return {
    ...cards,
    dateFilter: dates.dateFilter,
    galleryView,
    groupView: {
      groups,
      images,
      soldOutPackageIds: soldOutPackageIds(
        publicGroups,
        dates.unavailableOnDate,
      ),
    },
    requestedDate: dates.requestedDate,
  };
};
