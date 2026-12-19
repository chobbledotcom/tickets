/**
 * Data loaders for the listing entity page. Most serve the read-only tabs —
 * Overview, Attendees (roster), and Activity. Each one gathers exactly what
 * its own tab renders. The expensive decrypted-attendee fetch therefore runs
 * for the two tabs that show the roster, and for no other.
 *
 * `getListingAndGroups` is the exception, because the edit form and the edit
 * tab's panels both need it. It sits here rather than inside either of them.
 *
 * The panels themselves (ListingOverviewPanel / ListingRosterPanel) live in
 * the listings template. These loaders assemble their props from the DB.
 */

import { listingMoneyTotalsPart } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { rosterBookings } from "#booking/ticket-moves.ts";
import {
  type ActivityLogEntry,
  getListingActivityLog,
  listingActivityPart,
} from "#db/activity-log.ts";
import { listingGroupPart } from "#db/attendees/capacity/groups.ts";
import {
  decryptAttendees,
  hasListingRecipientEmail,
} from "#db/attendees/pii.ts";
import { categoryListingLinks } from "#db/categories.ts";
import { knownPart, readPage } from "#db/fill-together.ts";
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
import { loadAttendeeListDetails } from "#routes/admin/attendee-warnings.ts";
import {
  type PageCtx,
  panelWithBanner,
  type SlotLoader,
} from "#routes/admin/entity-pages.ts";
import type { AuthSession } from "#routes/auth.ts";
import {
  type ListingPublicPageState,
  listingPublicPageState,
} from "#routes/public/page-listings.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { readAttendeeListState } from "#shared/attendee-list-controls.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { listingLedgerHref } from "#shared/ledger-links.ts";
import { resolveListingDate } from "#shared/listing-defaults.ts";
import {
  getSessionPrivateKey,
  requireRequestPrivateKey,
} from "#shared/session-private-key.ts";
import { siteFeatures } from "#shared/site-features.ts";
import {
  ListingBanner,
  ListingOverviewPanel,
  overviewStatsFromDbStats,
} from "#templates/admin/listings/overview.tsx";
import { ListingRosterPanel } from "#templates/admin/listings/roster.tsx";
import {
  type Category,
  type Group,
  isPaidListing,
  type ListingWithCount,
} from "#types";
import { listingNoteFeature } from "./catalog-notes.ts";
import {
  dateOptionsFor,
  filterByDate,
  rosterListSetup,
} from "./listings-view.ts";
import { loadListingOr } from "./load-listing.ts";

/** Listing + its groups + aggregate recalculation, loaded for the edit pages. */
export const getListingAndGroups = async (
  listingId: number,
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
        readPage({
          categories: siteFeatures().categories
            ? categoryListingLinks.choicesPart(listingId)
            : knownPart({ options: [], selected: [] }),
          selectedGroupIds: listingGroups.idsPart(listingId),
          stored: storedListingPart(listingId),
          totals: listingAggregatePart(listingId),
        }),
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

/**
 * The listing entity page's loaded row: the listing plus the derived flags any
 * tab can gate on. `publicPage` is the one share-eligibility state from
 * {@link listingPublicPageState}. It explains why share, QR, and
 * booking-link actions are suppressed. `hasEmailableAttendees` gates the
 * owner-only Email action, so it never links to the compose page's
 * empty-recipient 404. It resolves lazily in the Actions tab's `prepare` hook
 * (via {@link listingHasEmailableAttendees}), not in the page-wide load. The
 * recipient decrypt therefore never runs for a tab with no Email action.
 */
export type LoadedListing = {
  listing: ListingWithCount;
  publicPage: ListingPublicPageState;
  notes: SystemNote[];
  hasEmailableAttendees: boolean;
};

/** Load the listing and its cheap gating flags, or null when it is gone.
 *  `hasEmailableAttendees` defaults to false here — the decrypt behind it is
 *  deferred to the Actions tab, the only surface that reads it. */
export const loadListingForPage = (
  id: number,
  session: AuthSession,
): Promise<LoadedListing | null> =>
  loadListingOr(id, async (listing) => {
    const { blocked, notes } = await readPage({
      blocked: nonStandaloneChildIdsPart([id]),
      notes: listingNoteFeature.page.notesPartFor(
        listing,
        await getSessionPrivateKey(session),
      ),
    });
    return {
      hasEmailableAttendees: false,
      listing,
      notes,
      publicPage: listingPublicPageState(listing, blocked.has(id)),
    };
  });

/** Whether the listing has at least one attendee with an email on file. This
 *  is the same recipient resolution the bulk-email compose route uses. The
 *  Email action's visibility then matches that page: it 404s on zero
 *  recipients. Runs only from the Actions tab's `prepare` hook, and only for
 *  owners. */
export const listingHasEmailableAttendees = async (
  listingId: number,
): Promise<boolean> => {
  const pk = await requireRequestPrivateKey();
  return hasListingRecipientEmail(listingId, pk);
};

export const loadListingBanner: SlotLoader<LoadedListing> = async (
  { listing, notes },
  ctx,
) =>
  ListingBanner({
    active: listing.active,
    deleteHref: listingNoteFeature.page.noteDeleteUrl,
    notes,
    surface: ctx.surface,
  });

/** Overview needs counts for the whole listing but names only for notes. */
const overviewDetails = (loaded: LoadedListing) => {
  const { listing } = loaded;
  return readPage({
    activity: listingActivityPreviewPart(loaded),
    attendeeAnswerMap: listingChoiceAnswersPart(listing.id),
    groupContext: listingGroupPart(listing.id, null),
    moneyTotals: listingMoneyTotalsPart(emptyRange, [listing.id]),
    notes: listingNotesPart(listing.id, requireRequestPrivateKey),
    questions: listingQuestionsPart(listing.id),
    stats: listingOverviewStatsPart(listing),
    totals: listingAggregatePart(listing.id),
  });
};

const listingOverviewData = async (loaded: LoadedListing) => {
  const { listing } = loaded;
  const [details] = await Promise.all([
    overviewDetails(loaded),
    deleteAllStaleReservations(),
  ]);
  const { attendeeAnswerMap, notes, questions, stats, totals, ...rest } =
    details;
  return {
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
};

export const loadListingOverview = panelWithBanner({
  banner: loadListingBanner,
  load: listingOverviewData,
  render: ({ listing, publicPage }, { surface }, details) =>
    ListingOverviewPanel({
      ...details,
      allowedDomain: getEffectiveDomain(),
      ledgerHref: adminDestinationAllowed("ledger", surface)
        ? listingLedgerHref(listing.id)
        : undefined,
      listing,
      publicPage,
      surface,
    }),
});

/** Build the Attendees (roster) tab: the filtered attendee table plus the
 *  failed-payments split-out and the quick add-attendee form. */
const listingRosterData = async (
  { listing }: LoadedListing,
  { query }: PageCtx,
) => {
  const privateKey = await requireRequestPrivateKey();
  const ids = [listing.id];
  const controls = rosterListSetup(listing, []);
  const state = readAttendeeListState(controls, query);
  const { groupContext, orders, questions, raw } =
    await listingChildren.withLinks(ids, (children) =>
      readPage(
        {
          groupContext: listingGroupPart(listing.id, state.date),
          ...rosterCustomerParts(listing.id),
          questions: listingQuestionsPart(listing.id),
        },
        children,
      ),
    );
  const attendees = await decryptAttendees(raw, privateKey);
  const setup = { ...controls, dates: dateOptionsFor(listing, attendees) };
  const filteredByDate = filterByDate(attendees, state.date);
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
  return {
    ...details,
    attendees: filteredByDate,
    childNames: (childrenLinks.listingsByKey.get(listing.id) ?? []).map(
      (child) => child.name,
    ),
    groupContext,
    list: { setup, state },
    pairBookings: rosterBookings(attendees),
  };
};

export const loadListingRoster = panelWithBanner({
  banner: loadListingBanner,
  load: listingRosterData,
  render: ({ listing }, ctx, details) =>
    ListingRosterPanel({
      ...details,
      allowedDomain: getEffectiveDomain(),
      listing,
      phonePrefix: settingsRead.phonePrefix,
      surface: ctx.surface,
    }),
});

/** How many recent entries the Overview tab's activity preview shows before
 *  "View all activity" links into the full Activity tab. */
const ACTIVITY_PREVIEW_LIMIT = 5;

/** The Overview tab's short activity preview. */
export const listingActivityPreviewPart = ({ listing }: LoadedListing) =>
  listingActivityPart(listing.id, ACTIVITY_PREVIEW_LIMIT);

/** The full activity log for the Activity tab. */
export const loadListingActivity = ({
  listing,
}: LoadedListing): Promise<ActivityLogEntry[]> =>
  getListingActivityLog(listing.id);
