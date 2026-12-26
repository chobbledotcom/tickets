import { defineAdminRoutes } from "#routes/admin/route-tables.ts";

/**
 * Admin calendar view routes
 */

import { linePair, pairBookingsOf } from "#booking/ticket-moves.ts";
import { logActivity } from "#db/activity-log.ts";
import { getListingRemainingForRange } from "#db/attendees/capacity/remaining.ts";
import { capacitySnapshotPart } from "#db/attendees/capacity/snapshot.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { ticketLinesForAttendeeQueryPart } from "#db/attendees/ticket-lines.ts";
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
  dailyAttendeeQuery,
  dailyAttendeesPart,
  listingAttendeeIdsQuery,
} from "#db/listings/attendees.ts";
import {
  type BookingLogisticsAssignment,
  bookingAssignmentKey,
  calendarAssignmentsPart,
  filterByMatchingAssignments,
} from "#db/logistics.ts";
import { logisticsAgentsPart } from "#db/logistics-agents.ts";
import { attendeeQuestionDataPart } from "#db/questions/attendee-answers/reads.ts";
import type { ValuesStatement } from "#db/select/expression.ts";
import { settingsRead } from "#db/settings/read.ts";
import { sql, sqlRows, typedSql } from "#db/sql.ts";
import {
  fieldById,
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

/** The date picker and the selected day use the same set of fixed listings. */
const standardByDate = (listings: ListingWithCount[]) =>
  pipe(
    mapNotNullish((listing: ListingWithCount) => {
      const date = listingDateToCalendarDate(listing.date);
      return date ? { date, listing } : null;
    }),
    groupToMap(
      (entry) => entry.date,
      (entry) => entry.listing,
    ),
  )(listings);

type CalendarContext = {
  allListings: ListingWithCount[];
  dailyListings: ListingWithCount[];
  standardByDate: Map<string, ListingWithCount[]>;
  privateKey: CryptoKey;
};

const unionWhenFixed = (
  daily: ValuesStatement<number>,
  fixedIds: readonly number[],
  fixed: () => ValuesStatement<number>,
) =>
  fixedIds.length === 0
    ? daily
    : typedSql<ValuesStatement<number>>(sql`${daily} UNION ${fixed()}`);

const fixedListingIdsQuery = (fixedIds: readonly number[]) =>
  typedSql<ValuesStatement<number>>(
    sql`SELECT column1 AS id FROM (VALUES ${sqlRows(
      fixedIds.map((id) => [id]),
    )})`,
  );

const dayQueries = (date: string, fixedIds: readonly number[]) => ({
  attendeeIds: unionWhenFixed(dailyAttendeeQuery(date, "id"), fixedIds, () =>
    listingAttendeeIdsQuery([...fixedIds], {
      activeOnly: true,
      kindScope: "attendees-and-servicing",
    }),
  ),
  listingIds: unionWhenFixed(
    dailyAttendeeQuery(date, "listingId"),
    fixedIds,
    () => fixedListingIdsQuery(fixedIds),
  ),
});

const compileDateOptions = (
  { dailyListings, standardByDate }: CalendarContext,
  attendeeDates: string[],
  holidays: Holiday[],
): DatePickerDate[] => {
  const availableDates = pipe(
    flatMap((listing: ListingWithCount) =>
      getAvailableDates(listing, holidays),
    ),
    (dates) => unique(dates),
  )(dailyListings);

  const allDates = sortStrings(
    unique([...availableDates, ...attendeeDates, ...standardByDate.keys()]),
  );
  const attendeeDateSet = new Set(attendeeDates);
  return map((d: string) => ({
    label: formatDateLabel(d),
    selectable:
      attendeeDateSet.has(d) ||
      standardByDate.get(d)?.some((listing) => listing.attendeeCount > 0) ===
        true,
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
type CalendarDay = {
  agents: LogisticsAgent[];
  agentFilter?: AgentFilter;
  attendees: CalendarAttendeeRow[];
  assignments: BookingLogisticsAssignment[];
};

/** A filtered export uses the same assignments for its columns. */
const filterAttendeesByAgent = (
  agent: string | null,
  agents: LogisticsAgent[],
  rows: CalendarAttendeeRow[],
  assignments: BookingLogisticsAssignment[],
): CalendarDay => {
  const agentFilter = parseAgentFilter(agent, idSet(agents));
  if (agentFilter === "all")
    return { agentFilter, agents, assignments, attendees: rows };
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
const buildLogisticsCsvContext = (
  listings: ListingWithCount[],
  { attendees, agents, assignments }: CalendarDay,
): CalendarLogisticsCsv | undefined => {
  if (!settingsRead.features.logistics) return;
  const listingIds = new Set(
    listings.filter((l) => l.usesLogistics).map((l) => l.id),
  );
  if (!attendees.some((a) => listingIds.has(a.listing_id))) return;
  return {
    agentNames: fieldById("name")(agents),
    assignments: new Map(
      assignments.map((r) => [
        bookingAssignmentKey(r.attendeeId, r.listingId),
        r,
      ]),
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
  return {
    allListings,
    dailyListings,
    privateKey,
    standardByDate: standardByDate(standardListings),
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
      assignments: [],
      attendees: [],
    });
  const { privateKey } = listings;
  const matching = listings.standardByDate.get(date) ?? [];
  const fixedIds = matching.map((listing) => listing.id);
  const agent = getSearchParam(request, "agent");
  const exportLegs = view === "csv" && settingsRead.features.logistics;
  const parts = {
    agents: settingsRead.features.logistics
      ? logisticsAgentsPart
      : knownPart<LogisticsAgent[]>([]),
    assignments:
      agent || exportLegs
        ? calendarAssignmentsPart(date, fixedIds)
        : knownPart<BookingLogisticsAssignment[]>([]),
    daily: dailyAttendeesPart(date),
    standard: attendeesByListingIdsPart(fixedIds, {
      activeOnly: true,
      kindScope: "attendees-and-servicing",
    }),
  };
  return combinePageParts(
    parts,
    async ({ daily, standard, agents, assignments }) => {
      const paidDaily =
        view === "csv" || listings.dailyListings.some(isPaidListing);
      const paidStandard = view === "csv" || matching.some(isPaidListing);
      const [dailyRows, standardRows] = await Promise.all([
        decryptAttendees(daily, privateKey, paidDaily),
        decryptAttendees(standard, privateKey, paidStandard),
      ]);
      const sorted = sortAttendeesByCreatedDesc([
        ...dailyRows,
        ...standardRows,
      ]);
      return filterAttendeesByAgent(
        agent,
        agents,
        buildCalendarAttendees(listings.allListings, sorted),
        assignments,
      );
    },
  );
};

/** Build availability-checker rows: every active listing with its remaining
 * capacity for the selected date (or overall, when no date is selected). */
const buildAvailabilityRows = (
  bookable: ListingWithCount[],
  remaining: ReadonlyMap<number, number>,
): AvailabilityRow[] =>
  map(
    (l: ListingWithCount): AvailabilityRow => ({
      canPayMore: l.canPayMore,
      id: l.id,
      name: l.name,
      remaining: requiredMapValue(remaining, l.id),
      total: l.maxAttendees,
      unitPrice: l.unitPrice,
    }),
  )(bookable);

/** Handle GET /admin/calendar. */
const handleAdminCalendarGet = (request: Request) =>
  withCalendarSession(
    "/admin/calendar",
    request,
    async (session, dateFilter) => {
      const context = await loadCalendarContext();
      const { allListings, privateKey } = context;
      const bookable = allListings.filter((listing) => listing.active);
      const fixedIds =
        dateFilter === null
          ? []
          : (context.standardByDate.get(dateFilter) ?? []).map(
              (listing) => listing.id,
            );
      const { attendeeIds: dayIds, listingIds: dayListingIds } =
        dateFilter === null
          ? { attendeeIds: [], listingIds: [] }
          : dayQueries(dateFilter, fixedIds);
      const {
        attendeeDates,
        capacity,
        day,
        holidays,
        pairLines,
        questionData,
      } = await listingGroups.withLinks(
        bookable.map((listing) => listing.id),
        (links) =>
          readPage(
            {
              attendeeDates: dailyAttendeeDatesPart(),
              capacity: capacitySnapshotPart(bookable, dateFilter, 1, {
                groupIdsByListingId: new Map(),
              }),
              day: calendarDayPart(request, dateFilter, context, "page"),
              holidays: activeHolidaysPart(),
              pairLines: ticketLinesForAttendeeQueryPart(dayIds),
              questionData: attendeeQuestionDataPart(
                dayListingIds,
                dayIds,
                privateKey,
              ),
            },
            links,
          ),
      );
      // The link read above filled the request cache for every bookable
      // listing, so this read answers from cache alone.
      const membership = await listingGroups.getIdsByKeys(
        bookable.map((listing) => listing.id),
      );
      const { agents, agentFilter, attendees } = day;
      const pairBookings = pairBookingsOf(attendees.map(linePair), pairLines);

      const availableDates = compileDateOptions(
        context,
        attendeeDates,
        holidays,
      );
      const remaining = await getListingRemainingForRange(
        bookable,
        { ...capacity, membership },
      );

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
          buildAvailabilityRows(bookable, remaining),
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
      const csv = generateCalendarCsv(
        day.attendees,
        buildLogisticsCsvContext(context.allListings, day),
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
