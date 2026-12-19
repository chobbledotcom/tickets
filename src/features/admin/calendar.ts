import { defineAdminRoutes } from "#routes/admin/route-tables.ts";

/**
 * Admin calendar view routes
 */

import { linePair } from "#booking/ticket-moves.ts";
import { logActivity } from "#db/activity-log.ts";
import { getListingRemainingForRange } from "#db/attendees/capacity/remaining.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { getPairBookings } from "#db/attendees/ticket-lines.ts";
import { readPage } from "#db/fill-together.ts";
import { activeHolidaysPart, type Holiday } from "#db/holidays.ts";
import {
  dailyAttendeeDatesPart,
  getAttendeesByListingIds,
  getDailyListingAttendeesByDate,
} from "#db/listings/attendees.ts";
import { getAllListings } from "#db/listings/records.ts";
import {
  bookingAssignmentKey,
  filterByMatchingAssignments,
  getLogisticsAssignmentsForAttendees,
} from "#db/logistics.ts";
import { logisticsAgents } from "#db/logistics-agents.ts";
import { loadAttendeeQuestionData } from "#db/questions/attendee-answers/reads.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  fieldById,
  filter,
  flatMap,
  groupToMap,
  map,
  mapNotNullish,
  partition,
  pipe,
  requiredMapValue,
  sortStrings,
  unique,
} from "#fp";
import { t } from "#i18n";
import {
  csvResponse,
  getDateFilter,
  getMonthFilter,
} from "#routes/admin/actions.ts";
import {
  type CalendarAttendee,
  type CalendarLogisticsCsv,
  generateCalendarCsv,
  toCalendarAttendees,
} from "#routes/admin/calendar-csv.ts";
import { type AuthSession, pageGuardFor } from "#routes/auth.ts";
import { htmlResponse, redirect } from "#routes/response.ts";
import { getSearchParam } from "#routes/url.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { getAvailableDates, listingDateToCalendarDate } from "#shared/dates.ts";
import { idSet } from "#shared/fp-records.ts";
import {
  type AgentFilter,
  assignmentMatchesAgentFilter,
  parseAgentFilter,
} from "#shared/logistics-filter.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { todayInTz } from "#shared/timezone.ts";
import type { AvailabilityRow } from "#templates/admin/availability-checker.tsx";
import {
  adminCalendarPage,
  type CalendarAttendeeRow,
} from "#templates/admin/calendar.tsx";
import type { DatePickerDate } from "#templates/date-picker.tsx";
import {
  type Attendee,
  isPaidListing,
  type ListingWithCount,
  type LogisticsAgent,
} from "#types";

/** Build a map of YYYY-MM-DD → listing IDs for standard listings that have a date */
const buildStandardListingDateMap = (
  listings: ListingWithCount[],
): Map<string, number[]> =>
  groupToMap(
    (entry: { calDate: string; id: number }) => entry.calDate,
    (entry) => entry.id,
  )(
    mapNotNullish(
      (listing: ListingWithCount): { calDate: string; id: number } | null => {
        const calDate = listingDateToCalendarDate(listing.date);
        return calDate ? { calDate, id: listing.id } : null;
      },
    )(listings),
  );

/** Every date a listing offers: available, already booked, and fixed. */
const compileDateOptions = (
  dailyListings: ListingWithCount[],
  attendeeDates: string[],
  standardListingDateMap: Map<string, number[]>,
  standardListings: ListingWithCount[],
  holidays: Holiday[],
): DatePickerDate[] => {
  const availableDates = pipe(
    flatMap((listing: ListingWithCount) =>
      getAvailableDates(listing, holidays),
    ),
    (dates) => unique(dates),
  )(dailyListings);

  const standardDates = Array.from(standardListingDateMap.keys());

  const allDates = sortStrings(
    unique([...availableDates, ...attendeeDates, ...standardDates]),
  );

  const attendeeDateSet = new Set(attendeeDates);
  // Standard listing dates with attendees count as having bookings
  const standardDatesWithBookings = new Set(
    pipe(
      filter((d: string) =>
        standardListings.some(
          (e) =>
            requiredMapValue(standardListingDateMap, d).includes(e.id) &&
            e.attendeeCount > 0,
        ),
      ),
    )(standardDates),
  );

  return map((d: string) => ({
    label: formatDateLabel(d),
    selectable: attendeeDateSet.has(d) || standardDatesWithBookings.has(d),
    value: d,
  }))(allDates);
};

/** Build calendar attendee rows by joining attendees with their listing info.
 * `listingId` mirrors each attendee's own `listing_id` (the join key), so the
 * shared {@link toCalendarAttendees} does the work and we only tack it on. */
const buildCalendarAttendees = (
  listings: ListingWithCount[],
  attendees: Attendee[],
): CalendarAttendeeRow[] =>
  toCalendarAttendees(attendees, listings).map((a) => ({
    ...a,
    listingId: a.listing_id,
  }));

/** The distinct attendee ids for a set of calendar rows. */
const attendeeIds = (attendees: CalendarAttendeeRow[]): number[] =>
  unique(map((a: CalendarAttendeeRow) => a.id)(attendees));

/** Load the logistics agents (when enabled) and parse the request's ?agent=
 * filter against them. Shared by the calendar view and CSV export. */
const resolveAgentFilter = async (
  request: Request,
): Promise<{ agents: LogisticsAgent[]; agentFilter: AgentFilter }> => {
  const agents = settingsRead.features.logistics
    ? await logisticsAgents.getAll()
    : [];
  const agentFilter = parseAgentFilter(
    getSearchParam(request, "agent"),
    idSet(agents),
  );
  return { agentFilter, agents };
};

/** Keep only the calendar attendees whose booking matches the agent filter
 * (start OR end agent). "all" short-circuits without a query. */
const filterAttendeesByAgent = async (
  attendees: CalendarAttendeeRow[],
  agentFilter: AgentFilter,
): Promise<CalendarAttendeeRow[]> => {
  if (agentFilter === "all") return attendees;
  const assignments = await getLogisticsAssignmentsForAttendees(
    attendeeIds(attendees),
  );
  return filterByMatchingAssignments(
    attendees,
    (a) => a.listingId,
    assignments,
    (a) =>
      assignmentMatchesAgentFilter(agentFilter, a.startAgentId, a.endAgentId),
  );
};

/** Build the logistics run-sheet context for the CSV export: the logistics
 * listing ids, an agent-name lookup, and each booking's assignment. Returns
 * undefined when logistics is off or no exported row is a logistics booking. */
const buildLogisticsCsvContext = async (
  listings: ListingWithCount[],
  attendees: CalendarAttendeeRow[],
  agents: { id: number; name: string }[],
): Promise<CalendarLogisticsCsv | undefined> => {
  if (!settingsRead.features.logistics) return;
  const listingIds = new Set(
    listings.filter((l) => l.usesLogistics).map((l) => l.id),
  );
  if (!attendees.some((a) => listingIds.has(a.listing_id))) return;
  const rows = await getLogisticsAssignmentsForAttendees(
    attendeeIds(attendees),
  );
  return {
    agentNames: fieldById("name")(agents),
    assignments: new Map(
      rows.map((r) => [bookingAssignmentKey(r.attendeeId, r.listingId), r]),
    ),
    listingIds,
  };
};

/** Sort attendees by newest registration first */
const sortAttendeesByCreatedDesc = (attendees: Attendee[]): Attendee[] =>
  attendees.toSorted(
    (a, b) => new Date(b.created).getTime() - new Date(a.created).getTime(),
  );

/** Auth + parse date filter from request, then call handler. The gate comes
 * from the route the handler serves. */
const withCalendarSession = (
  pattern: string,
  request: Request,
  handler: ResponseHandler<[session: AuthSession, dateFilter: string | null]>,
) =>
  pageGuardFor(adminDestinationAt(pattern))(request, (session) =>
    handler(session, getDateFilter(request)),
  );

/** Split the cached listing list once for the calendar view/export. */
const loadListingContext = async () => {
  const allListings = await getAllListings();
  const [dailyListings, standardListings] = partition(
    (listing: ListingWithCount) => listing.listingType === "daily",
  )(allListings);
  const standardListingDateMap = buildStandardListingDateMap(standardListings);
  return {
    allListings,
    dailyListings,
    standardListingDateMap,
    standardListings,
  };
};

/** Load and decrypt attendees for standard listings matching a calendar date */
const loadStandardListingAttendees = async (
  dateFilter: string,
  standardListingDateMap: Map<string, number[]>,
  privateKey: CryptoKey,
  standardListings?: ListingWithCount[],
): Promise<Attendee[]> => {
  const matchingListingIds = standardListingDateMap.get(dateFilter);
  if (!matchingListingIds || matchingListingIds.length === 0) return [];
  const rawStandardAttendees = await getAttendeesByListingIds(
    matchingListingIds,
    // Operational calendar (standard-listing rows + CSV): exclude no-quantity.
    { activeOnly: true, kindScope: "attendees-and-servicing" },
  );
  if (standardListings) {
    const matchingListings = standardListings.filter((e) =>
      matchingListingIds.includes(e.id),
    );
    const hasPaidListing = matchingListings.some(isPaidListing);
    return decryptAttendees(rawStandardAttendees, privateKey, hasPaidListing);
  }
  return decryptAttendees(rawStandardAttendees, privateKey);
};

/** Build availability-checker rows: every active listing with its remaining
 * capacity for the selected date (or overall, when no date is selected). */
const buildAvailabilityRows = async (
  listings: ListingWithCount[],
  dateFilter: string | null,
): Promise<AvailabilityRow[]> => {
  const bookable = filter((l: ListingWithCount) => l.active)(listings);
  const remaining = await getListingRemainingForRange(bookable, dateFilter, 1);
  return map(
    (l: ListingWithCount): AvailabilityRow => ({
      canPayMore: l.canPayMore,
      id: l.id,
      name: l.name,
      // getListingRemainingForRange returns an entry for every listing passed.
      remaining: requiredMapValue(remaining, l.id),
      total: l.maxAttendees,
      unitPrice: l.unitPrice,
    }),
  )(bookable);
};

/** Load, sort, and filter every attendee booked on one selected calendar date. */
const loadCalendarAttendeesForDate = async (
  dateFilter: string,
  listingCtx: Awaited<ReturnType<typeof loadListingContext>>,
  agentFilter: AgentFilter,
): Promise<CalendarAttendeeRow[]> => {
  const {
    allListings,
    dailyListings,
    standardListings,
    standardListingDateMap,
  } = listingCtx;
  const privateKey = await requireRequestPrivateKey();
  const [rawDailyAttendees, standardAttendees] = await Promise.all([
    getDailyListingAttendeesByDate(dateFilter),
    loadStandardListingAttendees(
      dateFilter,
      standardListingDateMap,
      privateKey,
      standardListings,
    ),
  ]);
  const hasPaidDailyListing = dailyListings.some(isPaidListing);
  const dailyAttendees = await decryptAttendees(
    rawDailyAttendees,
    privateKey,
    hasPaidDailyListing,
  );
  const sortedAttendees = sortAttendeesByCreatedDesc([
    ...dailyAttendees,
    ...standardAttendees,
  ]);
  return filterAttendeesByAgent(
    buildCalendarAttendees(allListings, sortedAttendees),
    agentFilter,
  );
};

/**
 * Handle GET /admin/calendar
 */
const handleAdminCalendarGet = (request: Request) =>
  withCalendarSession(
    "/admin/calendar",
    request,
    async (session, dateFilter) => {
      // The availability rows need only the listings, so they join this
      // Promise.all and overlap the date and holiday queries, not a later trip.
      const listingCtxPromise = loadListingContext();
      const loadAvailabilityRows = async (): Promise<AvailabilityRow[]> =>
        buildAvailabilityRows(
          (await listingCtxPromise).allListings,
          dateFilter,
        );
      const [listingCtx, { attendeeDates, holidays }, availabilityRows] =
        await Promise.all([
          listingCtxPromise,
          readPage({
            attendeeDates: dailyAttendeeDatesPart(),
            holidays: activeHolidaysPart(),
          }),
          loadAvailabilityRows(),
        ]);

      const {
        allListings,
        dailyListings,
        standardListings,
        standardListingDateMap,
      } = listingCtx;
      const { agents, agentFilter } = dateFilter
        ? await resolveAgentFilter(request)
        : { agentFilter: "all" as AgentFilter, agents: [] };
      const attendees = dateFilter
        ? await loadCalendarAttendeesForDate(
            dateFilter,
            listingCtx,
            agentFilter,
          )
        : [];

      const availableDates = compileDateOptions(
        dailyListings,
        attendeeDates,
        standardListingDateMap,
        standardListings,
        holidays,
      );
      const [questionData, pairBookings] = await Promise.all([
        loadAttendeeQuestionData(
          attendees.map((a) => a.listingId),
          attendees.map((a) => a.id),
          await requireRequestPrivateKey(),
        ),
        getPairBookings(attendees.map(linePair)),
      ]);

      return htmlResponse(
        adminCalendarPage(
          attendees,
          pairBookings,
          getEffectiveDomain(),
          session,
          dateFilter,
          availableDates,
          todayInTz(settingsRead.timezone),
          getMonthFilter(request),
          settingsRead.phonePrefix,
          questionData,
          allListings.some(isPaidListing),
          availabilityRows,
          agents,
          agentFilter,
        ),
      );
    },
  );

/**
 * Handle GET /admin/calendar/export (CSV export for calendar view)
 */
const handleAdminCalendarExport = (request: Request) =>
  withCalendarSession(
    "/admin/calendar/export",
    request,
    async (_session, dateFilter) => {
      if (!dateFilter) {
        return redirect(
          "/admin/calendar",
          t("admin.calendar.select_date_export"),
          false,
        );
      }

      const privateKey = await requireRequestPrivateKey();
      const [listingCtx, rawDailyAttendees] = await Promise.all([
        loadListingContext(),
        getDailyListingAttendeesByDate(dateFilter),
      ]);
      const { allListings, standardListingDateMap } = listingCtx;

      const [dailyDecrypted, standardAttendees] = await Promise.all([
        decryptAttendees(rawDailyAttendees, privateKey),
        loadStandardListingAttendees(
          dateFilter,
          standardListingDateMap,
          privateKey,
        ),
      ]);

      const allAttendees = sortAttendeesByCreatedDesc([
        ...dailyDecrypted,
        ...standardAttendees,
      ]);
      const { agents, agentFilter } = await resolveAgentFilter(request);
      const attendees = await filterAttendeesByAgent(
        buildCalendarAttendees(allListings, allAttendees),
        agentFilter,
      );
      const calendarAttendees: CalendarAttendee[] = attendees;

      const logisticsCsv = await buildLogisticsCsvContext(
        allListings,
        attendees,
        agents,
      );
      const csv = generateCalendarCsv(
        calendarAttendees,
        logisticsCsv,
        settingsRead.timezone,
      );
      const filename = `calendar_${dateFilter}_attendees.csv`;
      await logActivity(`Calendar CSV exported for date ${dateFilter}`);
      return csvResponse(csv, filename);
    },
  );

/** Calendar routes */
export const adminHandlers = defineAdminRoutes({
  "GET /admin/calendar": handleAdminCalendarGet,
  "GET /admin/calendar/export": handleAdminCalendarExport,
});
