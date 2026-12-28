/** A listing tab shares its first batch with the notes and public page state. */

import { listingMoneyTotalsPart } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { rosterBookings } from "#booking/ticket-moves.ts";
import { listingActivityPart } from "#db/activity-log.ts";
import { listingGroupPart } from "#db/attendees/capacity/groups.ts";
import {
  combinePageParts,
  type PagePart,
  projectPart,
  readPage,
} from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { groups } from "#db/groups.ts";
import { listingOverviewStatsPart } from "#db/listing-overview-stats.ts";
import {
  hydrateListingLinks,
  listingChildren,
  nonStandaloneChildIdsPart,
} from "#db/listing-parents.ts";
import {
  compareListingAggregates,
  type ListingAggregateRecalculation,
  listingAggregatePart,
} from "#db/listings/aggregates.ts";
import { rosterCustomerParts } from "#db/listings/attendees.ts";
import {
  listingWithCountPart,
  storedListingPart,
} from "#db/listings/records.ts";
import { listingNotesPart } from "#db/notes/queries.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { deleteAllStaleReservations } from "#db/processed-payments.ts";
import { listingChoiceAnswersPart } from "#db/questions/attendee-answers/reads.ts";
import { listingQuestionsPart } from "#db/questions/queries.ts";
import { settingsRead } from "#db/settings/read.ts";
import { loadAttendeeListDetails } from "#features/admin/attendee-warnings.ts";
import {
  type EntityBannerPart,
  panelPart,
} from "#features/admin/entity-pages.ts";
import { categoryListingLinks } from "#features/categories/db.ts";
import {
  type ListingPublicPageState,
  listingPublicPageState,
} from "#features/public/page-listings.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { parseIsoDateParam } from "#shared/dates.ts";
import { listingLedgerHref } from "#shared/ledger-links.ts";
import { resolveListingDate } from "#shared/listing-defaults.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  ListingBanner,
  ListingOverviewPanel,
  overviewStatsFromDbStats,
} from "#templates/admin/listings/overview.tsx";
import { ListingRosterPanel } from "#templates/admin/listings/roster.tsx";
import {
  type Category,
  type Group,
  isOwnerRole,
  isPaidListing,
  type ListingWithCount,
} from "#types";
import { listingNoteFeature } from "./catalog-notes.ts";
import {
  dateOptionsFor,
  openRosterDay,
  rosterSelection,
} from "./listings-view.ts";
import { staffNotesPart } from "./record-notes.ts";

export const listingEditFields = (
  listing: ListingWithCount,
  data: {
    allGroups: Group[];
    categories: { options: Category[]; selected: number[] } | null;
    selectedGroupIds: number[];
    totals: Parameters<typeof compareListingAggregates>[1];
  },
) => ({
  aggregateRecalculation: compareListingAggregates(listing, data.totals),
  categories: data.categories?.options,
  groups: data.allGroups,
  listing,
  selectedCategoryIds: data.categories?.selected,
  selectedGroupIds: data.selectedGroupIds,
});

/** Listing + its groups + aggregate recalculation, loaded for the edit pages. */
export const getListingAndGroups = async (
  listingId: number,
): Promise<{
  aggregateRecalculation: ListingAggregateRecalculation;
  categories: Category[] | undefined;
  groups: Group[];
  listing: ListingWithCount;
  selectedCategoryIds: number[] | undefined;
  selectedGroupIds: number[];
} | null> => {
  const { allGroups, categories, selectedGroupIds, stored, totals } =
    await runWithPrimaryReads(() =>
      readPage({
        allGroups: groups.allPart(),
        categories: categoryListingLinks.choicesWhenEnabledPart(listingId),
        selectedGroupIds: listingGroups.idsPart(listingId),
        stored: storedListingPart(listingId),
        totals: listingAggregatePart(listingId),
      }),
    );
  // Do not pre-fill the stale date that a daily listing can still store.
  const listing = stored === null ? null : resolveListingDate(stored);
  return listing
    ? listingEditFields(listing, {
        allGroups,
        categories,
        selectedGroupIds,
        totals,
      })
    : null;
};

export type LoadedListing = {
  listing: ListingWithCount;
  publicPage: ListingPublicPageState;
};

/** Stage 1 entity part: the listing row and whether it is a non-standalone child. */
export const listingPageEntityPart = (
  id: number,
): PagePart<LoadedListing | null> =>
  combinePageParts(
    {
      blocked: nonStandaloneChildIdsPart([id]),
      listing: listingWithCountPart(id),
    },
    ({ blocked, listing }) =>
      listing === null
        ? null
        : {
            listing,
            publicPage: listingPublicPageState(listing, blocked.has(id)),
          },
  );

/** Stage 1 banner part: editors keep the deactivated warning with zero
 * system_notes SQL. Staff batch their note read into Stage 1. */
export const listingBannerPart: EntityBannerPart<LoadedListing> = async (
  id,
  ctx,
) => {
  const deleteHref = listingNoteFeature.page.noteDeleteUrl;
  return projectPart(
    await staffNotesPart("listing", id, ctx.session),
    ({ isOwner, notes }) =>
      ({ listing }) =>
        ListingBanner({ active: listing.active, deleteHref, isOwner, notes }),
  );
};

/** Overview needs counts for the whole listing but names only for notes. */
const overviewDetailsPart = (id: number) => ({
  ...combinePageParts(
    {
      activity: listingActivityPreviewPart(id),
      attendeeAnswerMap: listingChoiceAnswersPart(id),
      groupContext: listingGroupPart(id, null),
      moneyTotals: listingMoneyTotalsPart(emptyRange, [id]),
      notes: listingNotesPart(id, requireRequestPrivateKey),
      questions: listingQuestionsPart(id),
      statsFor: listingOverviewStatsPart(id),
      totals: listingAggregatePart(id),
    },
    (details) => details,
  ),
  alongside: deleteAllStaleReservations(),
});

export const listingOverviewPanel = panelPart<
  LoadedListing,
  Awaited<ReturnType<ReturnType<typeof overviewDetailsPart>["rows"]>>
>(overviewDetailsPart, (details, { listing, publicPage }, { session }) => {
  const { attendeeAnswerMap, notes, questions, statsFor, totals, ...rest } =
    details;
  const isOwner = isOwnerRole(session.adminLevel);
  const paid = isPaidListing(listing);
  return ListingOverviewPanel({
    ...rest,
    ...notes,
    aggregateRecalculation: compareListingAggregates(listing, totals),
    allowedDomain: getEffectiveDomain(),
    isOwner,
    listing,
    publicPage,
    questionData: { attendeeAnswerMap, questions },
    stats: overviewStatsFromDbStats(
      statsFor(paid),
      listing.attendeeCount,
      details.moneyTotals.grossSales,
      paid,
    ),
    ...(isOwner ? { ledgerHref: listingLedgerHref(listing.id) } : {}),
  });
});

const rosterDetailsPart = (id: number, date: string | null) =>
  combinePageParts(
    {
      children: listingChildren.idsByKeyPart([id]),
      groupContext: listingGroupPart(id, date),
      ...rosterCustomerParts(id),
      questions: listingQuestionsPart(id),
    },
    (data) => data,
  );

/** Build the Attendees (roster) tab: the filtered attendee table plus the
 *  failed-payments split-out and the quick add-attendee form. */
export const listingRosterPanel = panelPart<
  LoadedListing,
  Awaited<ReturnType<ReturnType<typeof rosterDetailsPart>["rows"]>>
>(
  (id, { query }) =>
    rosterDetailsPart(id, parseIsoDateParam(query.get("date"))),
  async (
    { groupContext, orders, questions, raw },
    { listing },
    { query, session },
  ) => {
    const privateKey = await requireRequestPrivateKey();
    const ids = [listing.id];
    const { controls, state } = rosterSelection(listing, query);
    const setup = { ...controls, dates: dateOptionsFor(listing, raw) };
    const filteredByDate = await openRosterDay(raw, state.date, privateKey);
    // The warning and notes summaries include Failed Payments and ignore check-in.
    const [childrenLinks, details] = await Promise.all([
      hydrateListingLinks(listingChildren, ids),
      loadAttendeeListDetails(filteredByDate, privateKey, {
        kind: "roster",
        listingId: listing.id,
        orders,
        questions,
      }),
    ]);
    const children = childrenLinks.listingsByKey.get(listing.id) ?? [];
    return ListingRosterPanel({
      ...details,
      allowedDomain: getEffectiveDomain(),
      attendees: filteredByDate,
      childNames: children.map((child) => child.name),
      groupContext,
      isOwner: isOwnerRole(session.adminLevel),
      list: { setup, state },
      listing,
      pairBookings: rosterBookings(raw),
      phonePrefix: settingsRead.phonePrefix,
    });
  },
);

/** How many recent entries the Overview tab's activity preview shows before
 *  "View all activity" links into the full Activity tab. */
const ACTIVITY_PREVIEW_LIMIT = 5;

/** The Overview tab's short activity preview. */
export const listingActivityPreviewPart = (listingId: number) =>
  listingActivityPart(listingId, ACTIVITY_PREVIEW_LIMIT);
