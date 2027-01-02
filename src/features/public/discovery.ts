/**
 * Decides which public booking links can be shown.
 *
 * Children cannot start a booking, so they never get their own public booking
 * link. Parents show as sold out when none of their required children can be
 * booked. The final date-specific check still happens when the buyer submits.
 *
 * The capacity and allocation facts the gates read live in
 * {@link ./discovery/combined-capacity.ts}. This module owns the
 * classification surfaces.
 */

import { buildTicketListing, type TicketListing } from "#booking/model.ts";
import {
  type StockCapacityRows,
  sharedGroupCapacitiesRowsPart,
  stockFromCapacityRows,
} from "#db/attendees/capacity/groups.ts";
import {
  capacitySnapshotPart,
  type LinkedDateCapacityRows,
  snapshotFromDateRows,
} from "#db/attendees/capacity/snapshot.ts";
import {
  knownPart,
  type PagePart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import {
  listingIdsWithLinks,
  loadParentAndChildLinks,
  nonStandaloneChildIdsPart,
} from "#db/listing-parents.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
import { isRegistrationClosed } from "#features/http/format.ts";
import { identity, mapById, mapNotNullish, requiredMapValue } from "#fp";
import { countsPerDate } from "#shared/capacity/rules.ts";
import { childIdsMatching } from "#shared/child-parents.ts";
import { clampDurationDays, type ListingWithCount } from "#types";
import type { PackageCapacity } from "./child-listings.ts";
import {
  type ChildCapacityInfo,
  childCapacityInfo,
  childJoinsMinimumBooking,
  combinedChildCapacity,
  evaluateParentPairs,
  type ParentPairEvaluation,
} from "./discovery/combined-capacity.ts";
import { distinctListings, listingBatch } from "./ticket-listings.ts";

/**
 * Four sets, because a child is treated differently by structure, by whether it
 * sells alone, and by whether any parent can still offer it:
 *
 * - `childIds` is structural. The group-liveness gate treats a flagged child as
 *   a non-member, so a group of only `bookable_alone` children is not live.
 * - `nonStandaloneChildIds` suppresses a call to action the booking entry point
 *   rejects anyway.
 * - `addOnChildIds` has at least one bookable parent. A child whose every
 *   parent is dead renders unavailable and never points at nothing.
 * - `soldOutParentIds` is judged on combined parent-and-child demand.
 */
export type DiscoveryClassification = {
  childIds: ReadonlySet<number>;
  nonStandaloneChildIds: ReadonlySet<number>;
  addOnChildIds: ReadonlySet<number>;
  soldOutParentIds: ReadonlySet<number>;
};

/** Whether a *parent* can currently offer its children as add-ons: its own
 * row must be active AND not sold out AND not registration-closed. A parent
 * that fails one of those three checks cannot fold a child into a booking. A
 * child whose only parents are all such has no live parent page to be offered
 * under — a dead end. Judged date-less (the parent's own row availability),
 * matching the rest of discovery. */
const parentBookable = (
  parent: ListingWithCount,
  groupRemaining: number | undefined,
): boolean => {
  if (!parent.active) return false;
  const info = buildTicketListing(
    parent,
    isRegistrationClosed(parent),
    groupRemaining,
  );
  return !info.isSoldOut && !info.isClosed;
};

type DiscoveryCapacityRequest = {
  blocked: ReadonlySet<number> | undefined;
  holidayPart: PagePart<Holiday[]>;
  ids: readonly number[];
  involved: readonly number[];
  stockRowsPart: PagePart<StockCapacityRows>;
};

const readDiscoveryCapacity = ({
  blocked,
  holidayPart,
  ids,
  involved,
  stockRowsPart,
}: DiscoveryCapacityRequest): Promise<{
  holidays: Holiday[];
  membership: ReadonlyMap<number, number[]>;
  nonStandaloneChildIds: ReadonlySet<number>;
  stockRows: StockCapacityRows;
}> =>
  readPage({
    holidays: holidayPart,
    membership: listingGroups.idsByKeyPart(involved),
    nonStandaloneChildIds: blocked
      ? knownPart(blocked)
      : nonStandaloneChildIdsPart(ids),
    stockRows: stockRowsPart,
  });

/** Cards and detail need stock for the displayed listings too. A link
 * check only needs stock for the parents and children it found. */
export const loadDiscovery = async (
  listings: readonly ListingWithCount[],
  stockFor: "linked" | "displayed" | "order" = "linked",
  blocked?: ReadonlySet<number>,
  date: string | null = null,
  preloaded?: {
    dateRows?: LinkedDateCapacityRows | null;
    stockRows: StockCapacityRows;
  },
) => {
  const ids = listings.map((l) => l.id);
  const { childrenByParent, parentIdsByChild, parentsByChild } =
    await loadParentAndChildLinks(ids);
  const childIds = listingIdsWithLinks(parentIdsByChild);
  const listingById = mapById(identity<ListingWithCount>)(listings);
  const everyChild = [...childrenByParent.values()].flat();
  // Displayed children whose add-on label we decide (`parentsByChild` keys are
  // in `listingById`). Fetch their own group-remaining for the combined check.
  const displayedChildren = mapNotNullish((id: number) => listingById.get(id))([
    ...parentsByChild.keys(),
  ]);
  const everyParent = [...parentsByChild.values()].flat();
  const allChildren = [...everyChild, ...displayedChildren];
  const { all, ids: involved } = listingBatch([
    ...listings,
    ...everyChild,
    ...everyParent,
  ]);
  const needsHolidays = allChildren.length > 0;
  const stockListings =
    stockFor === "linked"
      ? distinctListings([...allChildren, ...everyParent])
      : all;
  const stockOptions = {
    dailyChildren: allChildren.filter((child) =>
      countsPerDate(child.listingType),
    ),
    includeDailyTotals: stockFor === "order",
  };
  const stockRowsPart = preloaded
    ? knownPart<StockCapacityRows>(preloaded.stockRows)
    : sharedGroupCapacitiesRowsPart(stockListings, stockOptions);
  const widestSpanDays = Math.max(
    1,
    ...all
      .filter((listing) => countsPerDate(listing.listingType))
      .map((listing) => clampDurationDays(listing.durationDays)),
  );
  const stockResult = await readDiscoveryCapacity({
    blocked,
    holidayPart: needsHolidays
      ? activeHolidaysPart()
      : knownPart<Holiday[]>([]),
    ids,
    involved,
    stockRowsPart,
  });
  const { holidays, membership, nonStandaloneChildIds } = stockResult;
  const stock = stockFromCapacityRows(
    stockResult.stockRows,
    stockListings,
    membership,
    stockOptions,
  );
  const dateSnapshot =
    date === null
      ? undefined
      : preloaded?.dateRows
        ? snapshotFromDateRows(
            preloaded.dateRows,
            all,
            date,
            widestSpanDays,
            membership,
            stock.remaining,
          )
        : await readPart(
            capacitySnapshotPart(all, date, widestSpanDays, {
              groupIdsByListingId: membership,
            }),
          );
  const parentGroupRemaining = stock.ownRemaining;
  const caps = childCapacityInfo(stock, membership);
  // A child is an add-on only when a bookable parent can offer it under
  // combined parent-child group demand. Checking only `parentBookable` can
  // mark a child available even when the parent reads sold out below. That
  // turns the note into a dead end, for example in a shared 1-spot capped
  // group. Evaluations run once per parent for both gates and walk every
  // offered pair.
  const bookableParentsForNonStandalone = [...parentsByChild]
    .filter(([childId]) => nonStandaloneChildIds.has(childId))
    .flatMap(([, parents]) =>
      parents.filter((p) => parentBookable(p, parentGroupRemaining.get(p.id))),
    );
  const evaluatedParents = distinctListings([
    ...bookableParentsForNonStandalone,
    ...mapNotNullish((id: number) => listingById.get(id))([
      ...childrenByParent.keys(),
    ]),
  ]);
  const evaluationsByParentId = new Map<number, ParentPairEvaluation[]>(
    evaluatedParents.map((parent) => [
      parent.id,
      evaluateParentPairs({
        caps,
        children: childrenByParent.get(parent.id) ?? [],
        holidays,
        parent,
      }),
    ]),
  );
  const addOnChildIds = childIdsMatching(parentsByChild, (parents, childId) => {
    // A `bookable_alone` child gets its own Book CTA, so it stays out of this
    // set. Otherwise `childCardState` short-circuits to "addon" instead of a
    // normal standalone card.
    if (!nonStandaloneChildIds.has(childId)) return false;
    // childId comes from the displayed `ids`, so it is always present in `listingById`.
    const child = requiredMapValue(listingById, childId);
    return parents.some(
      (p) =>
        parentBookable(p, parentGroupRemaining.get(p.id)) &&
        childJoinsMinimumBooking(
          p,
          child,
          caps,
          holidays,
          requiredMapValue(evaluationsByParentId, p.id),
        ),
    );
  });
  // The parent must also reach its own minimum: children that together serve
  // fewer parent tickets than that minimum sell the parent nothing.
  const parentReachesMinimum = (
    parent: ListingWithCount | undefined,
  ): boolean =>
    parent !== undefined &&
    Math.max(
      0,
      ...requiredMapValue(evaluationsByParentId, parent.id).map(
        (evaluation) => evaluation.combined,
      ),
    ) >= parent.minQuantity;
  const soldOutParentIds = new Set(
    [...childrenByParent.keys()].filter(
      (parentId) => !parentReachesMinimum(listingById.get(parentId)),
    ),
  );
  const classification: DiscoveryClassification = {
    addOnChildIds,
    childIds,
    nonStandaloneChildIds,
    soldOutParentIds,
  };
  return {
    all,
    childrenByParent,
    classification,
    dateSnapshot,
    holidays,
    membership,
    stock,
  };
};

/** Only cards with a standalone path can start an order or appear in the API. */
export const selectableCards = ({
  capacity,
  classification,
  listings,
}: {
  capacity: PackageCapacity;
  classification: DiscoveryClassification;
  listings: ListingWithCount[];
}) => {
  const offered = listings.filter(
    (listing) => !classification.nonStandaloneChildIds.has(listing.id),
  );
  return applyParentSoldOut(capacity.ticketsFor(offered), classification);
};

const asSoldOut = (info: TicketListing): TicketListing => ({
  ...info,
  isSoldOut: true,
  maxPurchasable: 0,
});

/** Apply the parent-sold-out classification to a list of {@link TicketListing}
 * (children are still returned — public cards keep the child's card and only
 * suppress its standalone CTA). A parent with no bookable child is projected to the
 * sold-out state. */
export const applyParentSoldOut = (
  listings: readonly TicketListing[],
  { soldOutParentIds }: Pick<DiscoveryClassification, "soldOutParentIds">,
): TicketListing[] =>
  listings.map((info) =>
    soldOutParentIds.has(info.listing.id) ? asSoldOut(info) : info,
  );

/**
 * A parent with no bookable child renders sold out, rather than a form that can
 * only fail at submit. The authoritative date-specific rejection still happens
 * in the submit fold.
 *
 * The test uses combined parent-and-child demand: two of them in one capped
 * group consume two spots. That cap is date-independent, so a group too small
 * to hold both reads sold out even for a daily child. `holidays` judges a daily
 * child on its own calendar, so a child full on one date does not force its
 * parent sold out for every date.
 */
export const applyBookingPageParentSoldOut = (
  listings: readonly TicketListing[],
  childrenByParentId: ReadonlyMap<number, TicketListing[]>,
  caps: ChildCapacityInfo,
  holidays: Holiday[],
): TicketListing[] =>
  listings.map((info) => {
    const children = childrenByParentId.get(info.listing.id);
    const anyBookable =
      children !== undefined &&
      combinedChildCapacity({
        caps,
        children: children.map((c) => c.listing),
        holidays,
        parent: info.listing,
      }) >= 1;
    if (children && children.length > 0 && !anyBookable) {
      return asSoldOut(info);
    }
    return info;
  });
