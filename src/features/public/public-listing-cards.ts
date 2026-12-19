/**
 * The listing cards and daily date filter for public discovery pages.
 * Each card carries group capacity, sold-out projection, and selected
 * attributes. Both /listings and category pages read this shape.
 */

import type { TicketListing } from "#booking/model.ts";
import type { ListingAttributesById } from "#db/attributes.ts";
import { readPage } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import type { Holiday } from "#db/holidays.ts";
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
import {
  applyParentSoldOut,
  type DiscoveryClassification,
} from "./discovery.ts";
import {
  addCatalogPageImageUrls,
  loadGroupCardImages,
  soldOutPackageIds,
} from "./group-liveness.ts";
import { loadDailyDateAvailability } from "./listing-date-availability.ts";
import { listingAttributes } from "./page-media.ts";
import { buildTicketListingsWithGroupCapacity } from "./ticket-listings.ts";

/** The card reads that need only the page's own listings: the capacity each
 *  card shows and the attributes the page selects. */
type CardReads = {
  attributesByListing: ListingAttributesById;
  ticketListings: TicketListing[];
};

/** Start the capacity and attribute reads as soon as the page's own catalog
 *  load resolves, beside the group decision that still runs. Call this before
 *  the group decision, so both read sets run together. */
export const startCardReads = async (
  listingsLoad: Promise<{ listings: ListingWithCount[] }>,
): Promise<CardReads> => {
  const { listings } = await listingsLoad;
  const ids = listings.map((listing) => listing.id);
  const details = listingGroups.withLinks(ids, (links) =>
    readPage({ attributesByListing: listingAttributes(ids) }, links),
  );
  const [{ attributesByListing }, ticketListings] = await Promise.all([
    details,
    buildTicketListingsWithGroupCapacity(listings),
  ]);
  return { attributesByListing, ticketListings };
};

const buildPublicListingCards = async (
  cardReads: Promise<CardReads>,
  classification: Promise<DiscoveryClassification>,
) => {
  const { attributesByListing, ticketListings } = await cardReads;
  const { addOnChildIds, nonStandaloneChildIds, soldOutParentIds } =
    await classification;
  return {
    attributesByListing,
    childStateOf: childCardState(nonStandaloneChildIds, addOnChildIds),
    listings: applyParentSoldOut(ticketListings, { soldOutParentIds }),
  };
};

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

/** The listings page and category pages show the same capacity, dates and images.
 *  `cardReads` holds the reads `startCardReads` began. */
export const loadCatalogPageCards = async (
  request: Request,
  cardReads: Promise<CardReads>,
  rows: ListingWithCount[],
  publicGroups: readonly GroupWithMembers[],
  holidays: Holiday[],
  intro: string | null,
  interleaveGroups: boolean,
  classification: Promise<DiscoveryClassification>,
) => {
  const groups = publicGroups.map(({ group }) => group);
  const galleryView = settingsRead.listingMode === "image";
  const [cards, dates, images] = await Promise.all([
    buildPublicListingCards(cardReads, classification),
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
        ...cards.listings.map((listing) => ({
          item: { kind: "listing" as const, listing },
          key: listingSortKey(listing.listing, holidays),
        })),
      ])
    : [
        ...sortGroups(regularGroups, holidays).map(({ group }) => ({
          group,
          kind: "group" as const,
        })),
        ...cards.listings.map((listing) => ({
          kind: "listing" as const,
          listing,
        })),
      ];
  return {
    attributesByListing: cards.attributesByListing,
    childStateOf: cards.childStateOf,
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
