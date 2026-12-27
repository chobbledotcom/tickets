/** A listing tab shares its first batch with the notes and public page state. */

import { listingMoneyTotalsPart } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { rosterBookings } from "#booking/ticket-moves.ts";
import { listingActivityPart } from "#db/activity-log.ts";
import { listingGroupPart } from "#db/attendees/capacity/groups.ts";
import { hasListingRecipientEmail } from "#db/attendees/pii.ts";
import {
  combinePageParts,
  type FillableRead,
  type PagePart,
  readPage,
  readPart,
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
import { storedListingPart } from "#db/listings/records.ts";
import { listingNotesPart } from "#db/notes/queries.ts";
import type { SystemNote } from "#db/notes/types.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { deleteAllStaleReservations } from "#db/processed-payments.ts";
import { listingChoiceAnswersPart } from "#db/questions/attendee-answers/reads.ts";
import { listingQuestionsPart } from "#db/questions/queries.ts";
import { settingsRead } from "#db/settings/read.ts";
import { loadAttendeeListDetails } from "#features/admin/attendee-warnings.ts";
import type { SlotLoader } from "#features/admin/entity-pages.ts";
import type { AuthSession } from "#features/auth.ts";
import { categoryListingLinks } from "#features/categories/db.ts";
import {
  type ListingPublicPageState,
  listingPublicPageState,
} from "#features/public/page-listings.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { listingLedgerHref } from "#shared/ledger-links.ts";
import { resolveListingDate } from "#shared/listing-defaults.ts";
import {
  getSessionPrivateKey,
  requireRequestPrivateKey,
} from "#shared/session-private-key.ts";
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
import { loadListingOr } from "./load-listing.ts";

/** Listing + its groups + aggregate recalculation, loaded for the edit pages. */
export const getListingAndGroups = async (
  listingId: number,
  prime?: readonly FillableRead[],
): Promise<{
  aggregateRecalculation: ListingAggregateRecalculation;
  categories: Category[];
  groups: Group[];
  listing: ListingWithCount;
  selectedCategoryIds: number[];
  selectedGroupIds: number[];
} | null> => {
  const [{ categories, selectedGroupIds, stored, totals }, allGroups] =
    await Promise.all([
      runWithPrimaryReads(() =>
        readPage(
          {
            categories: categoryListingLinks.choicesPart(listingId),
            selectedGroupIds: listingGroups.idsPart(listingId),
            stored: storedListingPart(listingId),
            totals: listingAggregatePart(listingId),
          },
          prime,
        ),
      ),
      groups.getAll(),
    ]);
  // Do not pre-fill the stale date that a daily listing can still store.
  const listing = stored === null ? null : resolveListingDate(stored);
  return listing
    ? {
        aggregateRecalculation: compareListingAggregates(listing, totals),
        categories: categories.options,
        groups: allGroups,
        listing,
        selectedCategoryIds: categories.selected,
        selectedGroupIds,
      }
    : null;
};

type RenderListingPanel = (
  publicPage: ListingPublicPageState,
) => JSX.Element | Promise<JSX.Element>;

export type LoadedListing = {
  listing: ListingWithCount;
  publicPage: ListingPublicPageState;
  notes: SystemNote[];
  panel: RenderListingPanel | null;
  hasEmailableAttendees: boolean;
};

export type ListingPanel = (listing: ListingWithCount) => PagePart<JSX.Element>;

/** The active tab can finish its panel after the public page check. */
export type ListingRead = (input: {
  listing: ListingWithCount;
  session: AuthSession;
  query: URLSearchParams;
  prime: readonly FillableRead[];
}) => Promise<{
  render?: RenderListingPanel;
  hasEmailableAttendees?: boolean;
} | null>;

export const loadListingForPage = (
  id: number,
  session: AuthSession,
  load?: ListingRead,
  query = new URLSearchParams(),
): Promise<LoadedListing | null> =>
  loadListingOr(id, async (listing) => {
    const header = combinePageParts(
      {
        blocked: nonStandaloneChildIdsPart([id]),
        notes: listingNoteFeature.page.notesPartFor(
          listing,
          await getSessionPrivateKey(session),
        ),
      },
      ({ blocked, notes }) => ({
        listing,
        notes,
        publicPage: listingPublicPageState(listing, blocked.has(id)),
      }),
    );
    const tab = await load?.({ listing, prime: header.reads, query, session });
    const frame = tab ? await header.rows() : await readPart(header);
    return {
      ...frame,
      hasEmailableAttendees: tab?.hasEmailableAttendees ?? false,
      panel: tab?.render ?? null,
    };
  });

export const listingHasEmailableAttendees = async (
  listingId: number,
  prime?: readonly FillableRead[],
): Promise<boolean> => {
  const pk = await requireRequestPrivateKey();
  return hasListingRecipientEmail(listingId, pk, prime);
};

export const loadListingBanner: SlotLoader<LoadedListing> = async (
  { listing, notes },
  ctx,
) =>
  ListingBanner({
    active: listing.active,
    deleteHref: listingNoteFeature.page.noteDeleteUrl,
    isOwner: isOwnerRole(ctx.session.adminLevel),
    notes,
  });

/** Overview needs counts for the whole listing but names only for notes. */
const overviewDetails = (
  listing: ListingWithCount,
  prime: readonly FillableRead[],
) =>
  readPage(
    {
      activity: listingActivityPreviewPart({ listing }),
      attendeeAnswerMap: listingChoiceAnswersPart(listing.id),
      groupContext: listingGroupPart(listing.id, null),
      moneyTotals: listingMoneyTotalsPart(emptyRange, [listing.id]),
      notes: listingNotesPart(listing.id, requireRequestPrivateKey),
      questions: listingQuestionsPart(listing.id),
      stats: listingOverviewStatsPart(listing),
      totals: listingAggregatePart(listing.id),
    },
    prime,
  );

export const loadListingOverview: ListingRead = async ({
  listing,
  session,
  prime,
}) => {
  const [details] = await Promise.all([
    overviewDetails(listing, prime),
    deleteAllStaleReservations(),
  ]);
  const { attendeeAnswerMap, notes, questions, stats, totals, ...rest } =
    details;
  const data = {
    ...rest,
    ...notes,
    aggregateRecalculation: compareListingAggregates(listing, totals),
    questionData: { attendeeAnswerMap, questions },
    stats: overviewStatsFromDbStats(
      stats,
      listing.attendeeCount,
      details.moneyTotals.grossSales,
      isPaidListing(listing),
    ),
  };
  const isOwner = isOwnerRole(session.adminLevel);
  return {
    render: (publicPage) =>
      ListingOverviewPanel({
        ...data,
        allowedDomain: getEffectiveDomain(),
        isOwner,
        listing,
        publicPage,
        ...(isOwner ? { ledgerHref: listingLedgerHref(listing.id) } : {}),
      }),
  };
};

/** Build the Attendees (roster) tab: the filtered attendee table plus the
 *  failed-payments split-out and the quick add-attendee form. */
export const loadListingRoster: ListingRead = async ({
  listing,
  prime,
  query,
  session,
}) => {
  const privateKey = await requireRequestPrivateKey();
  const ids = [listing.id];
  const { controls, state } = rosterSelection(listing, query);
  const { groupContext, orders, questions, raw } =
    await listingChildren.withLinks(ids, (children) =>
      readPage(
        {
          groupContext: listingGroupPart(listing.id, state.date),
          ...rosterCustomerParts(listing.id),
          questions: listingQuestionsPart(listing.id),
        },
        [...prime, ...children],
      ),
    );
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
  return {
    render: () =>
      ListingRosterPanel({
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
      }),
  };
};

/** How many recent entries the Overview tab's activity preview shows before
 *  "View all activity" links into the full Activity tab. */
const ACTIVITY_PREVIEW_LIMIT = 5;

/** The Overview tab's short activity preview. */
export const listingActivityPreviewPart = ({
  listing,
}: Pick<LoadedListing, "listing">) =>
  listingActivityPart(listing.id, ACTIVITY_PREVIEW_LIMIT);
