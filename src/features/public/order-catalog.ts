/**
 * The order gallery's catalog: the listing cards, the packages, and the
 * judged options for both. Each option's demand comes from the one judge
 * (`#booking/option-demand.ts`). The demand covers its own units, the child
 * units the booking form auto-folds, and the days the form's own span rules
 * give them. The gallery and the form can therefore never disagree about
 * what a booking takes.
 */

import type { TicketListing } from "#booking/model.ts";
import {
  judgeOptionDemand,
  type OptionVerdict,
  widestAlternative,
} from "#booking/option-demand.ts";
import {
  type GroupCapacityInfo,
  groupCapacityInfo,
} from "#booking/package-cap.ts";
import type { CapacitySnapshot } from "#db/attendees/capacity/snapshot.ts";
import { packageMemberMaps } from "#db/groups/statements.ts";
import type { Holiday } from "#features/holidays/db.ts";
import { requiredMapValue } from "#fp";
import { mapDefinedBy } from "#shared/fp-records.ts";
import {
  listingOption,
  type OrderOption,
  packageOption,
} from "#shared/order/options.ts";
import type { Group, ListingWithCount } from "#types";
import { type CatalogRequest, loadPackageCatalog } from "./catalog.ts";
import { allChildListings } from "./child-listings.ts";
import { selectableCards } from "./discovery.ts";
import { distinctListings } from "./ticket-listings.ts";
import type { ChildrenByParentId } from "./types.ts";

/** One selectable package with everything its card and its option need. */
type OrderPackage = {
  group: Group;
  members: ListingWithCount[];
  /** How many units of each member one package books. */
  quantities: ReadonlyMap<number, number>;
};

/** Everything the order surfaces share: the listing cards, the packages, and
 * the availability-resolved listings the options' judge reads. The options
 * themselves are judged per request (their demand depends on the chosen
 * date) — see {@link judgeOrderOptions}. */
export type OrderCatalog = {
  dateSnapshot?: CapacitySnapshot;
  gallery: Awaited<ReturnType<typeof loadPackageCatalog>>["gallery"];
  groups: GroupCapacityInfo;
  /** The children the options' folded demand draws from. */
  childListings: ListingWithCount[];
  childrenByParentId: ChildrenByParentId;
  holidays: Holiday[];
  /** Every parent's availability-resolved listing, cards and package
   * members alike. */
  parentInfoById: ReadonlyMap<number, TicketListing>;
  packages: OrderPackage[];
  ticketListings: TicketListing[];
};

/** Merge one option's card gate with the judge's verdict. The judge decides
 * whether the form can book the option. Its realisable alternatives — the
 * units and the days they occupy, per bookable span — replace the card's
 * own, and the widest alternative is the committed preview. */
export const judgedOption = (
  option: OrderOption,
  verdict: OptionVerdict,
): OrderOption => {
  if (verdict.outcome.state !== "bookable") {
    return {
      ...option,
      bookableAlone: false,
      spanDaysByListingId: verdict.spanDaysByListingId,
    };
  }
  const widest = widestAlternative(verdict.outcome.alternatives);
  return {
    ...option,
    alternatives: verdict.outcome.alternatives.map(
      ({ spanDaysByListingId, unitsByListingId }) => ({
        spanDaysByListingId,
        unitsByListingId,
      }),
    ),
    bookableAlone: option.bookableAlone,
    spanDaysByListingId: widest.spanDaysByListingId,
    unitsByListingId: widest.unitsByListingId,
  };
};

/** Judge every option in gallery order: the bookable packages lead, then the
 * listing cards. Each option asks the one judge what the booking form folds
 * for it, at the chosen date (or date-less, in the form's render phase). */
export const judgeOrderOptions = (
  catalog: OrderCatalog,
  date: string | null,
  holidays: Holiday[],
): OrderOption[] => [
  ...catalog.packages.map((pkg) =>
    judgedOption(
      packageOption(pkg.group, pkg.members, pkg.quantities, true),
      judgeOptionDemand({
        childrenByParentId: catalog.childrenByParentId,
        date,
        holidays,
        isPackage: true,
        parents: pkg.members.map((member) =>
          requiredMapValue(catalog.parentInfoById, member.id),
        ),
        quantities: pkg.quantities,
      }),
    ),
  ),
  ...catalog.ticketListings.map((info) =>
    judgedOption(
      listingOption(info.listing, !info.isSoldOut && !info.isClosed),
      judgeOptionDemand({
        childrenByParentId: catalog.childrenByParentId,
        date,
        holidays,
        isPackage: false,
        parents: [info],
        quantities: new Map([[info.listing.id, info.listing.minQuantity]]),
      }),
    ),
  ),
];

/** Load the order page's catalog: the selectable listing cards, bookable
 * packages with their members, and the children the options' demand folds.
 * Reads are flat in the catalog's size: one hydration covers every parent's
 * children, and judging adds no reads. */
export const loadOrderCatalog = async (
  request: CatalogRequest,
): Promise<OrderCatalog> => {
  const catalog = await loadPackageCatalog(request);
  const {
    capacity,
    dateSnapshot,
    gallery,
    holidays,
    orderRemaining,
    packageGroups,
    pricesByGroup,
  } = catalog;
  const ticketListings = selectableCards(catalog);
  // A bookable bundle always has membership price rows.
  const packages = packageGroups.map(
    ({ group, members }): OrderPackage => ({
      group,
      members,
      quantities: packageMemberMaps(requiredMapValue(pricesByGroup, group.id))
        .quantities,
    }),
  );
  // Every option's children load once here, so the judge can answer the
  // demand the form will fold for each option without reading again.
  const memberListings = distinctListings(
    packages.flatMap((pkg) => pkg.members),
  );
  const cardIds = new Set(ticketListings.map((info) => info.listing.id));
  const parentInfos = [
    ...ticketListings,
    ...capacity.ticketsFor(
      memberListings.filter((listing) => !cardIds.has(listing.id)),
    ),
  ];
  const childrenByParentId = mapDefinedBy(
    parentInfos,
    (info) => info.listing.id,
    (info) => capacity.childrenByParentId.get(info.listing.id),
  );
  return {
    childListings: allChildListings(childrenByParentId),
    childrenByParentId,
    ...(dateSnapshot ? { dateSnapshot } : {}),
    gallery,
    groups: groupCapacityInfo(orderRemaining, capacity.groupIdsByListingId),
    holidays,
    packages,
    parentInfoById: new Map(
      parentInfos.map((info): [number, TicketListing] => [
        info.listing.id,
        info,
      ]),
    ),
    ticketListings,
  };
};
