/**
 * The listing cards and daily date filter for public discovery pages.
 * Each card carries group capacity, sold-out projection, and selected
 * attributes. Both /listings and category pages read this shape.
 */

import { listingAttributes } from "#db/attributes.ts";
import { combinePageParts } from "#db/fill-together.ts";
import { activeHolidaysPart, type Holiday } from "#db/holidays.ts";
import { settingsRead } from "#db/settings/read.ts";
import { partition } from "#fp";
import {
  groupSortKey,
  listingSortKey,
  sortGroups,
  sortWithCatalogKeys,
} from "#shared/catalog-order.ts";
import { parseIsoDateParam } from "#shared/dates.ts";
import { CATALOG_DATE_FIELD } from "#shared/public-pages.ts";
import type { CatalogCardItem } from "#templates/public/homepage.tsx";
import {
  childCardState,
  type DailyDateFilter,
} from "#templates/public/listing-cards.tsx";
import type { GroupWithMembers, ListingWithCount } from "#types";
import { applyParentSoldOut } from "./discovery.ts";
import {
  addCatalogPageImageUrls,
  type CatalogRows,
  loadGroupCardImages,
  soldOutPackageIds,
  startCatalog,
} from "./group-liveness.ts";
import { loadDailyDateAvailability } from "./listing-date-availability.ts";
import { buildTicketListingsWithGroupCapacity } from "./ticket-listings.ts";

/** Resolve the `?date=` availability snapshot for a public discovery page.
 *  Present whenever daily cards are on the page so the form renders and
 *  invites a date. */
const loadPublicDateFilter = async (
  request: Request,
  listings: readonly ListingWithCount[],
  holidays: readonly Holiday[],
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
          holidays,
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
  catalog: Promise<CatalogRows>,
  intro: string | null,
  interleaveGroups: boolean,
) => {
  const contents = await catalog;
  const rows = contents.listings;
  const details = combinePageParts(
    {
      attributesByListing: listingAttributes(rows.map((row) => row.id)),
      holidays: activeHolidaysPart(),
    },
    (values) => values,
  );
  const {
    decision,
    details: { attributesByListing, holidays },
  } = await startCatalog(contents, details);
  const [{ groups: publicGroups, classification }, tickets] = await Promise.all(
    [decision, buildTicketListingsWithGroupCapacity(rows)],
  );
  const { nonStandaloneChildIds, addOnChildIds } = classification;
  const listings = applyParentSoldOut(tickets, classification);
  const groups = publicGroups.map(({ group }) => group);
  const galleryView = settingsRead.listingMode === "image";
  const [dates, images] = await Promise.all([
    loadPublicDateFilter(request, rows, holidays, publicGroups),
    loadGroupCardImages(galleryView, groups),
    addCatalogPageImageUrls(rows, groups, intro),
  ]);
  const [packageGroups, regularGroups] = partition(
    ({ group }: GroupWithMembers) => group.isPackage,
  )(publicGroups);
  const packages = sortGroups(packageGroups, holidays).map(
    ({ group }) => group,
  );
  const entries: CatalogCardItem[] = interleaveGroups
    ? sortWithCatalogKeys<CatalogCardItem>([
        ...regularGroups.map(({ group, members }) => ({
          item: { group, kind: "group" as const },
          key: groupSortKey(group, members, holidays),
        })),
        ...listings.map((listing) => ({
          item: { kind: "listing" as const, listing },
          key: listingSortKey(listing.listing, holidays),
        })),
      ])
    : [
        ...sortGroups(regularGroups, holidays).map(({ group }) => ({
          group,
          kind: "group" as const,
        })),
        ...listings.map((listing) => ({
          kind: "listing" as const,
          listing,
        })),
      ];
  return {
    attributesByListing,
    childStateOf: childCardState(nonStandaloneChildIds, addOnChildIds),
    dateFilter: dates.dateFilter,
    entries,
    galleryView,
    groupView: {
      images,
      packages,
      soldOutPackageIds: soldOutPackageIds(
        publicGroups,
        dates.unavailableOnDate,
      ),
    },
    requestedDate: dates.requestedDate,
  };
};
