import { defineAdminRoutes } from "#routes/admin/route-tables.ts";

/**
 * Admin calendar view routes
 */

import { linePair } from "#booking/ticket-moves.ts";
import { logActivity } from "#db/activity-log.ts";
import { getListingRemainingForRange } from "#db/attendees/capacity/remaining.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { pairBookingsPart } from "#db/attendees/ticket-lines.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { activeHolidaysPart, type Holiday } from "#db/holidays.ts";
import {
  attendeesByListingIdsPart,
  dailyAttendeeDatesPart,
  dailyAttendeesPart,
} from "#db/listings/attendees.ts";
import {
  type BookingLogisticsAssignment,
  bookingAssignmentKey,
  filterByMatchingAssignments,
  getLogisticsAssignmentsForAttendees,
} from "#db/logistics.ts";
import { logisticsAgentsPart } from "#db/logistics-agents.ts";
import { attendeeQuestionDataPart } from "#db/questions/attendee-answers/reads.ts";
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
  listingsAndPrivateKey,
} from "#routes/admin/actions.ts";
import {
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

type CalendarContext = {
  allListings: ListingWithCount[];
  dailyListings: ListingWithCount[];
  standardListingDateMap: Map<string, number[]>;
  standardListings: ListingWithCount[];
  privateKey: CryptoKey;
};

/** Every date a listing offers: available, already booked, and fixed. */
const compileDateOptions = (
  { dailyListings, standardListingDateMap, standardListings }: CalendarContext,
  attendeeDates: string[],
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

type CalendarDay = {
  agents: LogisticsAgent[];
  agentFilter?: AgentFilter;
  attendees: CalendarAttendeeRow[];
  assignments?: BookingLogisticsAssignment[];
};

/** A filtered export uses the same assignments for its columns. */
const filterAttendeesByAgent = async (
  request: Request,
  agents: LogisticsAgent[],
  rows: CalendarAttendeeRow[],
): Promise<CalendarDay> => {
  const agentFilter = parseAgentFilter(
    getSearchParam(request, "agent"),
    idSet(agents),
  );
  if (agentFilter === "all") return { agentFilter, agents, attendees: rows };
  const assignments = await getLogisticsAssignmentsForAttendees(
    attendeeIds(rows),
  );
  const attendees = filterByMatchingAssignments(
    rows,
    (a) => a.listingId,
    assignments,
    (a) =>
      assignmentMatchesAgentFilter(agentFilter, a.startAgentId, a.endAgentId),
  );
  return { agentFilter, agents, assignments, attendees };
};

/** Build the logistics run-sheet context for the CSV export: the logistics
 * listing ids, an agent-name lookup, and each booking's assignment. Returns
 * undefined when logistics is off or no exported row is a logistics booking. */
const buildLogisticsCsvContext = async (
  listings: ListingWithCount[],
  { attendees, agents, assignments }: CalendarDay,
): Promise<CalendarLogisticsCsv | undefined> => {
  if (!settingsRead.features.logistics) return;
  const listingIds = new Set(
    listings.filter((l) => l.usesLogistics).map((l) => l.id),
  );
  if (!attendees.some((a) => listingIds.has(a.listing_id))) return;
  const rows =
    assignments ??
    (await getLogisticsAssignmentsForAttendees(attendeeIds(attendees)));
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
const loadCalendarContext = async (): Promise<CalendarContext> => {
  const [allListings, privateKey] = await listingsAndPrivateKey();
  const [dailyListings, standardListings] = partition(
    (listing: ListingWithCount) => listing.listingType === "daily",
  )(allListings);
  const standardListingDateMap = buildStandardListingDateMap(standardListings);
  return {
    allListings,
    dailyListings,
    privateKey,
    standardListingDateMap,
    standardListings,
  };
};

/** The CSV includes payment fields even when the listing is free. */
const calendarDayPart = (
  request: Request,
  date: string | null,
  listings: CalendarContext,
  view: "page" | "csv",
): PagePart<CalendarDay> => {
  if (!date)
    return knownPart<CalendarDay>({
      agents: [],
      attendees: [],
    });
  const { privateKey } = listings;
  const matching = listings.standardListingDateMap.get(date) ?? [];
  const parts = {
    agents: settingsRead.features.logistics
      ? logisticsAgentsPart
      : knownPart<LogisticsAgent[]>([]),
    daily: dailyAttendeesPart(date),
    standard: attendeesByListingIdsPart(matching, {
      activeOnly: true,
      kindScope: "attendees-and-servicing",
    }),
  };
  return combinePageParts(parts, async ({ daily, standard, agents }) => {
    const paidDaily =
      view === "csv" || listings.dailyListings.some(isPaidListing);
    const paidStandard =
      view === "csv" ||
      listings.standardListings.some(
        (listing) => isPaidListing(listing) && matching.includes(listing.id),
      );
    const [dailyRows, standardRows] = await Promise.all([
      decryptAttendees(daily, privateKey, paidDaily),
      decryptAttendees(standard, privateKey, paidStandard),
    ]);
    const sorted = sortAttendeesByCreatedDesc([...dailyRows, ...standardRows]);
    return filterAttendeesByAgent(
      request,
      agents,
      buildCalendarAttendees(listings.allListings, sorted),
    );
  });
};

/** Build availability-checker rows: every active listing with its remaining
 * capacity for the selected date (or overall, when no date is selected). */
const buildAvailabilityRows = async (
  bookable: ListingWithCount[],
  dateFilter: string | null,
): Promise<AvailabilityRow[]> => {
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

/** Handle GET /admin/calendar. */
const handleAdminCalendarGet = (request: Request) =>
  withCalendarSession(
    "/admin/calendar",
    request,
    async (session, dateFilter) => {
      const context = await loadCalendarContext();
      const { allListings, privateKey } = context;
      const bookable = allListings.filter((listing) => listing.active);
      const details = listingGroups.withLinks(
        bookable.map((listing) => listing.id),
        (links) =>
          readPage(
            {
              attendeeDates: dailyAttendeeDatesPart(),
              day: calendarDayPart(request, dateFilter, context, "page"),
              holidays: activeHolidaysPart(),
            },
            links,
          ),
      );
      const [{ attendeeDates, holidays, day }, availabilityRows] =
        await Promise.all([
          details,
          buildAvailabilityRows(bookable, dateFilter),
        ]);
      const { agents, agentFilter, attendees } = day;

      const availableDates = compileDateOptions(
        context,
        attendeeDates,
        holidays,
      );
      const { questionData, pairBookings } = await readPage({
        pairBookings: pairBookingsPart(attendees.map(linePair)),
        questionData: attendeeQuestionDataPart(
          unique(attendees.map((a) => a.listingId)),
          attendeeIds(attendees),
          privateKey,
        ),
      });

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

      const context = await loadCalendarContext();
      const day = await readPart(
        calendarDayPart(request, dateFilter, context, "csv"),
      );
      const logisticsCsv = await buildLogisticsCsvContext(
        context.allListings,
        day,
      );
      const csv = generateCalendarCsv(
        day.attendees,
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
