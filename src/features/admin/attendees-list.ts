/**
 * Admin attendees browser — a paginated, filterable list of every attendee
 * booking across all listings. Read-only. Per-attendee actions live on the
 * listing detail and attendee edit pages.
 */

import { activityStatement } from "#db/activity-log.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import {
  attendeesPagePart,
  BROWSING_FIELDS,
  getAttendeesPage,
} from "#db/attendees/queries.ts";
import { ATTENDEE_FIELDS } from "#db/attendees/select.ts";
import { readPage, readPageWithStatement } from "#db/fill-together.ts";
import { groupListingIdsQuery } from "#db/groups/table.ts";
import type { AttendeeBrowserListing } from "#db/listings/catalog.ts";
import { loadCatalogPair } from "#db/name-registry.ts";
import { settingsRead } from "#db/settings/read.ts";
import { csvResponse } from "#features/admin/actions.ts";
import { loadAttendeeListDetails } from "#features/admin/attendee-warnings.ts";
import { withPageData } from "#features/admin/page-route.ts";
import type { AuthSession } from "#features/auth.ts";
import {
  generateCalendarCsv,
  toCalendarAttendees,
} from "#features/calendar/csv.ts";
import { activeHolidaysPart } from "#features/holidays/db.ts";
import { htmlResponse } from "#features/response.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import { fieldById } from "#fp";
import { adminPattern } from "#shared/admin-surface.ts";
import {
  type AttendeeListSetup,
  type AttendeeListState,
  type AttendeeSort,
  readAttendeeListState,
} from "#shared/attendee-list-controls.ts";
import { groupAttendeeRows } from "#shared/attendee-table-rows.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { groupScopeOptions } from "#shared/ledger-scope.ts";
import { type ListingFilter, listingCategory } from "#shared/listing-filter.ts";
import { readAllPages } from "#shared/paged-read.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { sortListings } from "#shared/sort-listings.ts";
import { adminAttendeesListPage } from "#templates/admin/attendees-list.tsx";
import type { Attendee, NamedRecord } from "#types";

/** The browser's controls: every listing, every group, the type filter, sort
 *  (newest first unless the address says otherwise), and paging. */
const browserListSetup = (
  listings: AttendeeBrowserListing[],
  groups: NamedRecord[],
): BrowserList["setup"] => ({
  basePath: adminPattern("attendees"),
  csvPath: "/admin/attendees/csv",
  dates: [],
  defaultSort: "newest",
  groups,
  listings,
  withCheckin: false,
  withDates: false,
  withPaging: true,
  withTypes: true,
});

const resolveListingIds = (
  listingId: number | null,
  type: ListingFilter,
  listings: AttendeeBrowserListing[],
): number[] | null => {
  if (listingId !== null) return [listingId];
  if (type === "all") return null;
  return listings.filter((e) => listingCategory(e) === type).map((e) => e.id);
};

type BrowserList = {
  setup: AttendeeListSetup<AttendeeSort, AttendeeBrowserListing>;
  state: AttendeeListState<AttendeeSort>;
  listingIds: number[] | null;
  listingIdsQuery: ReturnType<typeof groupListingIdsQuery> | undefined;
};

/** The start that the Customers page and its CSV export share. */
const withBrowserList = (
  pattern: string,
  request: Request,
  handler: (session: AuthSession, list: BrowserList) => Promise<Response>,
): Promise<Response> =>
  withPageData(pattern, async (_session, request) => {
    const params = new URL(request.url).searchParams;
    const [listings, allGroups] = await loadCatalogPair();
    const groups = new Map(
      allGroups.map(({ id, name }) => [id, name] as const),
    );
    const setup = browserListSetup(listings, groupScopeOptions(groups));
    const state = readAttendeeListState(setup, params);
    return {
      listingIds: resolveListingIds(state.listingId, state.type, listings),
      listingIdsQuery:
        state.groupId === null
          ? undefined
          : groupListingIdsQuery(state.groupId),
      setup,
      state,
    };
  })(request, handler);

/** The fixed page size lives in the query. */
export const handleAttendeesListGet: TypedRouteHandler<
  "GET /admin/attendees"
> = (request) =>
  withBrowserList(
    "/admin/attendees",
    request,
    async (session, { setup, state, listingIds, listingIdsQuery }) => {
      const privateKey = await requireRequestPrivateKey();
      const {
        holidays,
        page: { rows, hasNext },
      } = await readPage({
        holidays: activeHolidaysPart(),
        page: attendeesPagePart({
          fields: BROWSING_FIELDS,
          listingIds,
          listingIdsSubquery: listingIdsQuery,
          page: state.page,
          sort: state.sort,
        }),
      });
      const decrypted = await decryptAttendees(rows, privateKey);
      // One row per attendee, its listings in the same display order as the
      // listings page (sortListings decides that order for both).
      const built = groupAttendeeRows(
        decrypted,
        sortListings(setup.listings, holidays),
      );
      const { systemNotes, warnings } = await loadAttendeeListDetails(
        decrypted,
        privateKey,
        { kind: "browser", listings: setup.listings },
      );

      return htmlResponse(
        adminAttendeesListPage({
          allowedDomain: getEffectiveDomain(),
          hasNext,
          names: fieldById("name")(decrypted),
          phonePrefix: settingsRead.phonePrefix,
          rows: built,
          session,
          setup,
          state,
          systemNotes,
          warnings,
        }),
      );
    },
  );

/** Every booking row of every attendee matching the filter, across all pages —
 * the export is not paginated. Reuses the page query, so the all-listings case
 * (null) stays an unfiltered query rather than an enormous `IN (...)` clause.
 * Note the page query matches ATTENDEES: a filtered call also returns a matched
 * attendee's bookings on other listings — the CSV handler re-narrows. */
/** Hard stop for the export's page walk. More pages than this means the page
 * cursor stopped advancing, not that a site really has this many bookings. */
const MAX_EXPORT_PAGES = 10_000;

const allAttendeeBookings = (
  listingIds: number[] | null,
  listingIdsQuery: ReturnType<typeof groupListingIdsQuery> | undefined,
  logStmt: Awaited<ReturnType<typeof activityStatement>>,
): Promise<Attendee[]> =>
  readAllPages(MAX_EXPORT_PAGES, async (page) => {
    const options = {
      fields: ATTENDEE_FIELDS,
      listingIds,
      listingIdsSubquery: listingIdsQuery,
      narrowToListingFilter: true,
      page,
      sort: "newest" as const,
    };
    if (page === 0) {
      return (
        await readPageWithStatement(
          { page: attendeesPagePart(options) },
          logStmt,
        )
      ).page;
    }
    return getAttendeesPage(options);
  });

/** Exports every booking that matches the filter, not only the visible page.
 *  The calendar CSV generator serves this export too, because both list
 *  attendees with their listing. */
export const handleAttendeesCsvExport: TypedRouteHandler<
  "GET /admin/attendees/csv"
> = (request) =>
  withBrowserList(
    "/admin/attendees/csv",
    request,
    async (_session, { setup, listingIds, listingIdsQuery }) => {
      const privateKey = await requireRequestPrivateKey();
      const logStmt = await activityStatement({
        message: "Customers CSV exported",
      });
      const bookings = await allAttendeeBookings(
        listingIds,
        listingIdsQuery,
        logStmt,
      );
      const attendees = await decryptAttendees(bookings, privateKey);
      const csv = generateCalendarCsv(
        toCalendarAttendees(attendees, setup.listings),
        undefined,
        settingsRead.timezone,
      );
      return csvResponse(csv, "attendees.csv");
    },
  );
