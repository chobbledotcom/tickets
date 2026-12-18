import { beforeAll } from "@std/testing/bdd";
import type { PairBookings } from "#booking/ticket-moves.ts";
import { fieldById } from "#fp";
import type { WarningsByAttendee } from "#routes/admin/attendee-warnings.ts";
import { rosterListSetup } from "#routes/admin/listings-view.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type {
  AttendeeFilter,
  AttendeeSort,
  DateOption,
} from "#shared/attendee-list-controls.ts";
import { listingLedgerHref } from "#shared/ledger-links.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { ListingEditPanel } from "#templates/admin/listings/edit-panel.tsx";
import {
  ListingOverviewPanel,
  overviewStatsFromAttendees,
} from "#templates/admin/listings/overview.tsx";
import { ListingRosterPanel } from "#templates/admin/listings/roster.tsx";
import type {
  ListingOverviewPanelOptions,
  RosterListView,
} from "#templates/admin/listings/types.ts";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { shownLineBookings } from "#test-utils/attendees/pair-bookings.ts";
import { withEnv } from "#test-utils/env.ts";

/** Run fn with CAN_BUILD_SITES pinned to `value` in this worker's env overlay
 *  — never the real process env, which every parallel test worker shares. */
export const withBuilderEnv =
  (value: string | undefined): ((fn: () => void) => void) =>
  (fn: () => void): void => {
    using _env = withEnv({ CAN_BUILD_SITES: value });
    fn();
  };
export const withBuilder = withBuilderEnv("true");
export const withoutBuilder = withBuilderEnv(undefined);

/** The roster options with the filter/sort choices written the way the old
 *  panel took them, so fixture-building tests stay terse: the helper builds
 *  the shared list view (setup + state) from them. */
type DetailOptions = Omit<
  Parameters<typeof ListingRosterPanel>[0],
  "list" | "surface" | "pairBookings" | "warnings"
> &
  Pick<
    ListingOverviewPanelOptions,
    "aggregateRecalculation" | "moneyTotals"
  > & {
    pairBookings?: PairBookings;
    warnings?: WarningsByAttendee;
    activeFilter?: AttendeeFilter;
    dateFilter?: string | null;
    sort?: AttendeeSort | null;
    availableDates?: DateOption[];
    surface?: AdminSurfaceContext;
    publicPage?: "available" | "child" | "inactive" | undefined;
  };

const rosterListViewOf = (opts: DetailOptions): RosterListView => ({
  setup: rosterListSetup(opts.listing, opts.availableDates ?? []),
  state: {
    checkin: opts.activeFilter ?? "all",
    date:
      opts.dateFilter === null || opts.dateFilter === undefined
        ? null
        : parseDateStringOrThrow(opts.dateFilter, "the test's date filter"),
    groupId: null,
    listingId: null,
    page: 0,
    sort: opts.sort ?? null,
    type: "all",
  },
});

/** Render the listing detail view the way the entity page composes it: the
 *  Overview panel (details table, income/ledger) plus the Roster panel (attendee
 *  table, filters, failed payments, add-attendee). The legacy `adminListingPage`
 *  composer was removed, so these tests assert against the live panels. */
export const renderListingDetail = (opts: DetailOptions): string =>
  String(
    ListingOverviewPanel({
      aggregateRecalculation: opts.aggregateRecalculation,
      allowedDomain: opts.allowedDomain,
      groupContext: opts.groupContext,
      ledgerHref: opts.moneyTotals
        ? listingLedgerHref(opts.listing.id)
        : undefined,
      listing: opts.listing,
      moneyTotals: opts.moneyTotals,
      // The Overview now takes precomputed stats + note-author names instead of
      // the raw attendee list; derive them from the fixture's attendees so these
      // tests exercise the same rendered output the SQL path produces.
      noteNames: fieldById("name")(opts.attendees),
      // Tests that say nothing about share eligibility render a live page.
      publicPage: opts.publicPage ?? "available",
      questionData: opts.questionData,
      stats: overviewStatsFromAttendees(
        opts.listing,
        opts.attendees,
        opts.paymentReferenceAttendeeIds,
      ),
      surface: opts.surface ?? surfaceCtx("manager", false),
      systemNotes: opts.systemNotes,
    }),
  ) + renderRosterPanel(opts);

/** Render only the Roster panel, for a test that must see what the roster
 *  itself draws — the overview's detail table renders the same labels. */
export const renderRosterPanel = (opts: DetailOptions): string =>
  String(
    ListingRosterPanel({
      ...opts,
      list: rosterListViewOf(opts),
      pairBookings:
        opts.pairBookings ??
        shownLineBookings(
          opts.attendees.map((attendee) => ({
            ...attendee,
            listingId: opts.listing.id,
          })),
        ),
      surface: opts.surface ?? surfaceCtx("manager", false),
      warnings: opts.warnings ?? new Map(),
    }),
  );

/** Render the listing detail view with the common defaults (localhost domain,
 *  no attendees); pass `extra` to override attendees, filters, ledger, etc. */
export const detailHtml = (
  listing: Parameters<typeof renderListingDetail>[0]["listing"],
  extra: Partial<Parameters<typeof renderListingDetail>[0]> = {},
): string =>
  renderListingDetail({
    allowedDomain: "localhost",
    attendees: [],
    listing,
    ...extra,
  });

/** Render the listing edit panel for `listing` with the shared session and no
 *  groups; pass `extra` for errors, selected groups, or aggregate mismatches. */
export const editPanelHtml = (
  listing: Parameters<typeof ListingEditPanel>[0]["listing"],
  extra: Partial<Parameters<typeof ListingEditPanel>[0]> = {},
): string =>
  String(
    ListingEditPanel({ groups: [], listing, session: OWNER_SESSION, ...extra }),
  );

/** Register the beforeAll hook every listing-template test shares.
 * Call it as the first statement INSIDE each top-level describe — at module
 * level it would register *global* hooks, which cannot be added once any
 * other module's tests exist (files share an isolate under the grouped
 * runner). */
export const registerListingTemplateHooks = (): void => {
  beforeAll(setupAdminPageTest);
};
