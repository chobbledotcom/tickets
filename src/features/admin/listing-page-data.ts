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

import { listingMoneyTotals } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { linePair } from "#booking/ticket-moves.ts";
import {
  type ActivityLogEntry,
  decryptLogRows,
  getListingActivityLog,
  listingActivityLogStatement,
} from "#db/activity-log.ts";
import {
  decryptAttendees,
  hasListingRecipientEmail,
} from "#db/attendees/pii.ts";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
import { getPairBookings } from "#db/attendees/ticket-lines.ts";
import { categoryListingLinks, getAdminCategories } from "#db/categories.ts";
import { pageRows, projectPageRows, readPage } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { groups } from "#db/groups.ts";
import { addNoteImageUrls } from "#db/image-urls.ts";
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
import { listingAttendeesStatement } from "#db/listings/attendees.ts";
import { storedListingPart } from "#db/listings/records.ts";
import {
  loadNotesForAttendees,
  loadNotesForListing,
} from "#db/notes/queries.ts";
import type { SystemNote } from "#db/notes/types.ts";
import { getAttendeeIdsWithPaymentReference } from "#db/payment-references.ts";
import { deleteAllStaleReservations } from "#db/processed-payments.ts";
import { getListingChoiceAnswerMap } from "#db/questions/attendee-answers/reads.ts";
import { listingQuestionsPart } from "#db/questions/queries.ts";
import { settingsRead } from "#db/settings/read.ts";
import { unique } from "#fp";
import { loadAttendeeWarnings } from "#routes/admin/attendee-warnings.ts";
import type { PageCtx } from "#routes/admin/entity-pages.ts";
import type { AuthSession } from "#routes/auth.ts";
import {
  type ListingPublicPageState,
  listingPublicPageState,
} from "#routes/public/page-listings.ts";
import { readAttendeeListState } from "#shared/attendee-list-controls.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { listingLedgerHref } from "#shared/ledger-links.ts";
import { resolveListingDate } from "#shared/listing-defaults.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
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
  filterByDate,
  loadGroupContext,
  loadListingQuestionData,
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
  const details = listingGroups.withLinks([listingId], (links) =>
    readPage(
      {
        stored: storedListingPart(listingId),
        totals: listingAggregatePart(listingId),
      },
      links,
    ),
  );
  const [
    { stored, totals },
    allGroups,
    selectedGroupIds,
    allCategories,
    selectedCategoryIds,
  ] = await Promise.all([
    details,
    groups.getAll(),
    listingGroups.getIds(listingId),
    getAdminCategories(),
    categoryListingLinks.categoryIdsForItem(listingId),
  ]);
  // Do not pre-fill the stale date that a daily listing can still store.
  const listing = stored === null ? null : resolveListingDate(stored);
  return listing
    ? {
        aggregateRecalculation: compareListingAggregates(listing, totals),
        categories: allCategories,
        groups: allGroups,
        listing,
        selectedCategoryIds,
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
      notes: await listingNoteFeature.page.notesPartFor(listing, session),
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

/** The Overview counts choices without access to free-text answers. */
const overviewDetails = async (loaded: LoadedListing) => {
  const { listing } = loaded;
  const { activity, questions, stats, totals } = await listingGroups.withLinks(
    [listing.id],
    (links) =>
      readPage(
        {
          activity: listingActivityPreviewPart(loaded),
          questions: listingQuestionsPart(listing.id),
          stats: listingOverviewStatsPart(listing),
          totals: listingAggregatePart(listing.id),
        },
        links,
      ),
  );
  const questionData = questions.length
    ? {
        attendeeAnswerMap: await getListingChoiceAnswerMap(listing.id),
        questions,
      }
    : undefined;
  return { activity, questionData, stats, totals };
};

/** Display names for the (few) attendees that authored a note, decrypting just
 *  their names — no key unwrap when the listing has no notes. */
const noteAuthorNames = async (
  notes: SystemNote[],
): Promise<Map<number, string>> =>
  notes.length === 0
    ? new Map()
    : getAttendeeNamesByIds(
        unique(notes.map((note) => note.entityId)),
        await requireRequestPrivateKey(),
      );

/** Build the Overview tab: the read-only details table, the income breakdown,
 *  and the attendee-notes summary. Reads only collated aggregates — the listing's
 *  individual attendee rows are never loaded or decrypted here (see
 *  {@link listingOverviewStatsPart}). */
export const loadListingOverviewPanel = async (
  loaded: LoadedListing,
  canViewLedger = false,
): Promise<JSX.Element> => {
  const { listing, publicPage } = loaded;
  const [
    { activity, questionData, stats, totals },
    moneyTotals,
    groupContext,
    systemNotes,
  ] = await Promise.all([
    overviewDetails(loaded),
    listingMoneyTotals(emptyRange, [listing.id]),
    // The Overview shows whole-listing totals across all dates.
    loadGroupContext(listing, null),
    loadNotesForListing(listing.id, requireRequestPrivateKey),
    deleteAllStaleReservations(),
  ]);
  const noteNames = await noteAuthorNames(systemNotes);
  await addNoteImageUrls(systemNotes);
  return ListingOverviewPanel({
    activity,
    aggregateRecalculation: compareListingAggregates(listing, totals),
    allowedDomain: getEffectiveDomain(),
    groupContext,
    publicPage,
    ...(canViewLedger ? { ledgerHref: listingLedgerHref(listing.id) } : {}),
    isOwner: canViewLedger,
    listing,
    noteNames,
    ...(questionData !== undefined ? { questionData } : {}),
    moneyTotals,
    stats: overviewStatsFromDbStats(
      stats,
      listing.attendeeCount,
      moneyTotals.grossSales,
      isPaidListing(listing),
    ),
    systemNotes,
  });
};

/** Build the Attendees (roster) tab: the filtered attendee table plus the
 *  failed-payments split-out and the quick add-attendee form. */
export const loadListingRosterPanel = async (
  { listing }: LoadedListing,
  ctx: PageCtx,
): Promise<JSX.Element> => {
  const privateKey = await requireRequestPrivateKey();
  const ids = [listing.id];
  const { questions, raw } = await listingChildren.withLinks(ids, (children) =>
    listingGroups.withLinks(ids, (groups) =>
      readPage(
        {
          questions: listingQuestionsPart(listing.id),
          raw: pageRows(listingAttendeesStatement(listing.id)),
        },
        [...children, ...groups],
      ),
    ),
  );
  const attendees = await decryptAttendees(raw, privateKey);
  const setup = rosterListSetup(listing, dateOptionsFor(listing, attendees));
  const state = readAttendeeListState(setup, ctx.query);
  const filteredByDate = filterByDate(attendees, state.date);
  const attendeeIds = filteredByDate.map((a) => a.id);
  const paymentReferences = getAttendeeIdsWithPaymentReference(filteredByDate);
  const [
    questionData,
    childrenLinks,
    groupContext,
    systemNotes,
    paymentReferenceAttendeeIds,
    pairBookings,
    warnings,
  ] = await Promise.all([
    loadListingQuestionData(listing.id, attendeeIds, questions),
    hydrateListingLinks(listingChildren, ids),
    // The date-scoped group cap for the per-date capacity summary. A no-op
    // (null date) when no daily date is selected.
    loadGroupContext(listing, state.date),
    // The notes and warnings summaries cover the same people: everyone
    // booked for the chosen date, Failed Payments included, whatever the
    // check-in filter shows.
    loadNotesForAttendees(attendeeIds, requireRequestPrivateKey),
    paymentReferences,
    getPairBookings(filteredByDate.map(linePair)),
    attendeeIds.length
      ? loadAttendeeWarnings(filteredByDate, () => paymentReferences)
      : new Map(),
  ]);
  await addNoteImageUrls(systemNotes);
  return ListingRosterPanel({
    allowedDomain: getEffectiveDomain(),
    attendees: filteredByDate,
    childNames: (childrenLinks.listingsByKey.get(listing.id) ?? []).map(
      (child) => child.name,
    ),
    groupContext,
    isOwner: isOwnerRole(ctx.session.adminLevel),
    list: { setup, state },
    listing,
    pairBookings,
    paymentReferenceAttendeeIds,
    phonePrefix: settingsRead.phonePrefix,
    questionData,
    systemNotes,
    warnings,
  });
};

/** How many recent entries the Overview tab's activity preview shows before
 *  "View all activity" links into the full Activity tab. */
const ACTIVITY_PREVIEW_LIMIT = 5;

/** The Overview tab's short activity preview. */
export const listingActivityPreviewPart = ({ listing }: LoadedListing) =>
  projectPageRows(
    listingActivityLogStatement(listing.id, ACTIVITY_PREVIEW_LIMIT),
    decryptLogRows,
  );

/** The full activity log for the Activity tab. */
export const loadListingActivity = ({
  listing,
}: LoadedListing): Promise<ActivityLogEntry[]> =>
  getListingActivityLog(listing.id);
