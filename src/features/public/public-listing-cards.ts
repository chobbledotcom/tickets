/**
 * The listing cards and daily date filter for public discovery pages.
 * Each card carries group capacity, sold-out projection, and selected
 * attributes. Both /listings and category pages read this shape.
 */

import type { GroupCapacityInfo } from "#booking/package-cap.ts";
import type { CapacitySnapshot } from "#db/attendees/capacity/snapshot.ts";
import { combinePageParts } from "#db/fill-together.ts";
import { activeListingIdsQuery } from "#db/listing-ids.ts";
import type { IdFilter } from "#db/select/expression.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type ListingAttributesById,
  listingAttributes,
} from "#features/attributes/db.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
import { identity, partition } from "#fp";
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
import type { PublicNavProps } from "#templates/public/shared.tsx";
import type { GroupWithMembers, ListingWithCount } from "#types";
import type { PackageCapacity } from "./child-listings.ts";
import {
  applyParentSoldOut,
  type DiscoveryClassification,
} from "./discovery.ts";
import {
  addCatalogPageImageUrls,
  loadCatalog,
  loadCatalogFromScope,
  loadGroupCardImages,
} from "./group-liveness.ts";
import { type CatalogRows, soldOutPackageIds } from "./group-members.ts";
import { loadDailyDateAvailability } from "./listing-date-availability.ts";
import { publicMenu } from "./site-nav.ts";

/** Resolve the `?date=` availability snapshot for a public discovery page.
 *  Present whenever daily cards are on the page so the form renders and
 *  invites a date. */
const loadPublicDateFilter = async (
  requestedDate: string | null,
  listings: readonly ListingWithCount[],
  holidays: readonly Holiday[],
  publicGroups: readonly GroupWithMembers[],
  capacity: GroupCapacityInfo,
  preloaded?: CapacitySnapshot,
): Promise<{
  dateFilter: DailyDateFilter | null;
  requestedDate: string | null;
  unavailableOnDate: ReadonlySet<number>;
}> => {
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
          capacity,
          preloaded,
        );
  const dateFilter =
    dailyListings.length > 0
      ? { date: requestedDate, unavailableIds: unavailableOnDate }
      : null;
  return { dateFilter, requestedDate, unavailableOnDate };
};

type CatalogPageDetails = {
  attributesByListing: ListingAttributesById;
  holidays: Holiday[];
  nav: PublicNavProps;
};

type CatalogPageResult = {
  capacity: PackageCapacity;
  classification: DiscoveryClassification;
  dateSnapshot: CapacitySnapshot | undefined;
  details: CatalogPageDetails;
  groups: GroupWithMembers[];
};

const requestedDateOf = (request: Request) =>
  parseIsoDateParam(new URL(request.url).searchParams.get(CATALOG_DATE_FIELD));

const catalogDetails = (
  activeCategoryId: number | undefined,
  listingIds: IdFilter,
) =>
  combinePageParts(
    {
      attributesByListing: listingAttributes(listingIds),
      holidays: activeHolidaysPart(),
      nav: publicMenu(
        null,
        activeCategoryId === undefined ? {} : { activeCategoryId },
      ),
    },
    identity,
  );

const finishCatalogPageCards = async (
  _request: Request,
  requestedDate: string | null,
  rows: readonly ListingWithCount[],
  catalog: CatalogPageResult,
  intro: string | null,
  activeCategoryId?: number,
) => {
  const {
    capacity,
    classification,
    dateSnapshot,
    groups: publicGroups,
    details: { attributesByListing, holidays, nav },
  } = catalog;
  const { nonStandaloneChildIds, addOnChildIds } = classification;
  const listings = applyParentSoldOut(
    capacity.ticketsFor(rows),
    classification,
  );
  const groups = publicGroups.map(({ group }) => group);
  const galleryView = settingsRead.listingMode === "image";
  const [dates, images] = await Promise.all([
    loadPublicDateFilter(
      requestedDate,
      rows,
      holidays,
      publicGroups,
      capacity,
      dateSnapshot,
    ),
    loadGroupCardImages(galleryView, groups),
    addCatalogPageImageUrls(rows, groups, intro),
  ]);
  const [packageGroups, regularGroups] = partition(
    ({ group }: GroupWithMembers) => group.isPackage,
  )(publicGroups);
  const packages = sortGroups(packageGroups, holidays).map(
    ({ group }) => group,
  );
  const entries: CatalogCardItem[] =
    activeCategoryId === undefined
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
    nav,
    requestedDate: dates.requestedDate,
  };
};

/** The listings page and category pages show the same capacity, dates and images. */
export const loadCatalogPageCards = async (
  request: Request,
  catalog: CatalogRows | Promise<CatalogRows>,
  intro: string | null,
  activeCategoryId?: number,
) => {
  const contents = await catalog;
  const rows = contents.listings;
  const requestedDate = requestedDateOf(request);
  const details = catalogDetails(
    activeCategoryId,
    rows.map((row) => row.id),
  );
  const result = await loadCatalog(
    contents,
    details,
    "displayed",
    requestedDate,
  );
  return finishCatalogPageCards(
    request,
    requestedDate,
    rows,
    result,
    intro,
    activeCategoryId,
  );
};

/** The public listings page reads rows, links, and details in one batch. */
export const loadListingsPageCards = async (
  request: Request,
  intro: string | null,
) => {
  const requestedDate = requestedDateOf(request);
  const result = await loadCatalogFromScope(
    "all",
    catalogDetails(undefined, activeListingIdsQuery()),
    "displayed",
    requestedDate,
  );
  return finishCatalogPageCards(
    request,
    requestedDate,
    result.listings,
    result,
    intro,
  );
};
