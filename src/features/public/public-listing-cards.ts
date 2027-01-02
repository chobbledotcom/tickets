/**
 * The listing cards and daily date filter for public discovery pages.
 * Each card carries group capacity, sold-out projection, and selected
 * attributes. Both /listings and category pages read this shape.
 */

import type { GroupCapacityInfo } from "#booking/package-cap.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import type { CapacitySnapshot } from "#db/attendees/capacity/snapshot.ts";
import { combinePageParts, readPart, whenPart } from "#db/fill-together.ts";
import { groupCardImagesPart } from "#db/images.ts";
import type { IdFilter } from "#db/select/expression.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type ListingAttributesById,
  selectedAttributesPart,
} from "#features/attributes/db.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
import { partition } from "#fp";
import {
  groupSortKey,
  listingSortKey,
  sortGroups,
  sortWithCatalogKeys,
} from "#shared/catalog-order.ts";
import { parseIsoDateParam } from "#shared/dates/index.ts";
import { CATALOG_DATE_FIELD } from "#shared/public/pages.ts";
import type { CatalogCardItem } from "#templates/public/homepage.tsx";
import {
  childCardState,
  type DailyDateFilter,
} from "#templates/public/listing-cards.tsx";
import type { PublicNavProps } from "#templates/public/shared.tsx";
import type {
  Category,
  GroupWithMembers,
  ItemImageColumns,
  ListingWithCount,
} from "#types";
import type { PackageCapacity } from "./child-listings.ts";
import {
  applyParentSoldOut,
  type DiscoveryClassification,
} from "./discovery.ts";
import {
  catalogPageImageUrlsPart,
  loadCatalogFromScope,
} from "./group-liveness.ts";
import { soldOutPackageIds } from "./group-members.ts";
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
  images: Map<number, ItemImageColumns> | undefined;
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
  activeCategorySlug: string | undefined,
  listingIds: IdFilter,
  groupIds: IdFilter,
) =>
  combinePageParts({
    attributesByListing: selectedAttributesPart("listing", listingIds),
    holidays: activeHolidaysPart(),
    images: whenPart(
      settingsRead.listingMode === "image",
      () => groupCardImagesPart(groupIds),
      undefined,
    ),
    nav: publicMenu(
      null,
      activeCategorySlug === undefined ? {} : { activeCategorySlug },
    ),
  });

const finishCatalogPageCards = async (
  requestedDate: string | null,
  rows: readonly ListingWithCount[],
  catalog: CatalogPageResult,
  intro: string | null,
  inCategoryOrder: boolean,
) => {
  const {
    capacity,
    classification,
    dateSnapshot,
    groups: publicGroups,
    details: { attributesByListing, holidays, images, nav },
  } = catalog;
  const { nonStandaloneChildIds, addOnChildIds } = classification;
  const listings = applyParentSoldOut(
    capacity.ticketsFor(rows),
    classification,
  );
  const groups = publicGroups.map(({ group }) => group);
  const galleryView = settingsRead.listingMode === "image";
  const [dates] = await Promise.all([
    loadPublicDateFilter(
      requestedDate,
      rows,
      holidays,
      publicGroups,
      capacity,
      dateSnapshot,
    ),
    readPart(catalogPageImageUrlsPart(rows, groups, intro)),
  ]);
  const [packageGroups, regularGroups] = partition(
    ({ group }: GroupWithMembers) => group.isPackage,
  )(publicGroups);
  const packages = sortGroups(packageGroups, holidays).map(
    ({ group }) => group,
  );
  const entries: CatalogCardItem[] = !inCategoryOrder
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

type CardsScope =
  | "all"
  | {
      readonly category: {
        readonly slug: string;
        readonly slugIndex: BlindIndex;
      };
    };

type LoadedCards = Awaited<ReturnType<typeof finishCatalogPageCards>>;

/** Both /listings and /category/:slug read rows, links, and details in one batch. */
export async function loadCatalogPageCards(
  request: Request,
  scope: "all",
  intro: string | null,
): Promise<LoadedCards>;
export async function loadCatalogPageCards(
  request: Request,
  scope: Exclude<CardsScope, "all">,
): Promise<(LoadedCards & { readonly category: Category }) | null>;
export async function loadCatalogPageCards(
  request: Request,
  scope: CardsScope,
  intro: string | null = null,
) {
  const requestedDate = requestedDateOf(request);
  const category = typeof scope === "string" ? null : scope.category;
  const details = (ids: IdFilter, groupIds: IdFilter) =>
    catalogDetails(category?.slug, ids, groupIds);
  const result =
    category === null
      ? {
          ...(await loadCatalogFromScope(
            "all",
            details,
            "displayed",
            requestedDate,
          )),
          category: null,
        }
      : await loadCatalogFromScope(
          { category: { slugIndex: category.slugIndex } },
          details,
          "displayed",
          requestedDate,
        );
  if (result === null) return null;
  const cards = await finishCatalogPageCards(
    requestedDate,
    result.listings,
    result,
    result.category !== null ? result.category.description : intro,
    result.category !== null,
  );
  return result.category !== null
    ? { ...cards, category: result.category }
    : cards;
}
