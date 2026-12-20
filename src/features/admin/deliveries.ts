import { defineAdminRoutes } from "#routes/admin/route-tables.ts";

/**
 * Delivery run sheet routes.
 *
 * `/admin/deliveries` shows the drop-offs and collections for the logistics
 * agents a user drives, with a per-leg done toggle. An agent-class user is
 * sent here as their only page and is pinned to today and tomorrow. Every
 * other admin route is closed to agents by the default auth gate. Owners and
 * managers reach it from the Calendar submenu and keep the full staff
 * navigation. They get the shared calendar date picker, so they can open any
 * date (and the day after it) rather than only today and tomorrow.
 */

import { decryptAttendees } from "#db/attendees/pii.ts";
import { attendeesByIdsPart } from "#db/attendees/queries.ts";
import { knownPart, readPage } from "#db/fill-together.ts";
import {
  type AgentRunLeg,
  agentRunSheetDatesPart,
  agentRunSheetPart,
  setLegDone,
} from "#db/logistics-run-sheet.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { userAgents } from "#db/user-agents.ts";
import { byId, isOneOf, requiredMapValue, unique, uniqueBy } from "#fp";
import { t } from "#i18n";
import { getDateFilter, getMonthFilter } from "#routes/admin/actions.ts";
import {
  type AuthSession,
  DELIVERY_FORM,
  deliveryPage,
  withAuth,
} from "#routes/auth.ts";
import { adminRedirect } from "#routes/response.ts";
import { addDays } from "#shared/dates.ts";
import { getFlash } from "#shared/flash-context.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import {
  isIsoDate,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  type DeliveryBookingView,
  type DeliveryDayGroup,
  renderRunSheetDays,
} from "#templates/admin/deliveries/run-sheet.tsx";
import { agentDeliveriesPage } from "#templates/admin/deliveries.tsx";
import { selectableDates } from "#templates/date-picker.tsx";
import { type Attendee, isStaffRole } from "#types";

/** Lookups used to flesh out a bare run-sheet leg into a display row. */
type LegLookups = {
  attendeeById: Map<number, Attendee>;
  listingNameById: Map<number, string>;
  agentNameById: Map<number, string>;
};

/** Drop-off legs sort ahead of collection legs within a booking. */
const legOrder = (kind: AgentRunLeg["kind"]): number =>
  kind === "start" ? 0 : 1;

const toDeliveryLegView = (
  leg: AgentRunLeg,
  lookups: LegLookups,
): DeliveryBookingView["legs"][number] => ({
  agentName: requiredMapValue(lookups.agentNameById, leg.agentId),
  date: leg.date,
  done: leg.done,
  kind: leg.kind,
  time: leg.time,
});

const toBookingView = (
  bookingLegs: readonly AgentRunLeg[],
  lookups: LegLookups,
): DeliveryBookingView => {
  const first = requireValue(bookingLegs[0], "Booking legs are non-empty");
  const attendee = requiredMapValue(lookups.attendeeById, first.attendeeId);
  return {
    address: attendee.address,
    attendeeId: first.attendeeId,
    attendeeName: attendee.name,
    legs: bookingLegs
      .map((leg) => toDeliveryLegView(leg, lookups))
      .toSorted((a, b) => legOrder(a.kind) - legOrder(b.kind)),
    listingId: first.listingId,
    listingName: requiredMapValue(lookups.listingNameById, first.listingId),
    phone: attendee.phone,
    ticketToken: attendee.ticket_token,
  };
};

const firstLegTime = (booking: DeliveryBookingView): string =>
  requireValue(booking.legs[0], "Booking view has at least one leg").time;

/** Group one date's legs into bookings, so a listing's drop-off and collection
 * for the day appear together under a single entry. Bookings are ordered by
 * their earliest leg time then listing name. Within a booking the drop-off
 * comes before the collection. Each leg comes from a real booking for one of
 * the user's real agents, so the attendee/listing/agent lookups always hit. */
const bookingsForDate = (
  legs: AgentRunLeg[],
  date: string,
  lookups: LegLookups,
): DeliveryBookingView[] => {
  const grouped = Map.groupBy(
    legs.filter((l) => l.date === date),
    (leg) => `${leg.attendeeId}|${leg.listingId}`,
  );
  return [...grouped.values()]
    .map((bookingLegs) => toBookingView(bookingLegs, lookups))
    .toSorted(
      (a, b) =>
        firstLegTime(a).localeCompare(firstLegTime(b)) ||
        a.listingName.localeCompare(b.listingName),
    );
};

/** Where the owner edits the run-sheet templates. Null for every viewer who
 * cannot open advanced settings, so no forbidden link renders. */
const editTemplateHref = (session: AuthSession): string | null =>
  session.adminLevel === "owner" && settingsRead.features.logistics
    ? "/admin/logistics/run-sheet"
    : null;

const loadLegLookups = async (
  legs: AgentRunLeg[],
  privateKey: CryptoKey,
): Promise<LegLookups> => {
  const attendeeIds = unique(legs.map((leg) => leg.attendeeId));
  const parts = {
    agentNameById: namesByIdsPart(
      tables.logistics_agents,
      unique(legs.map((leg) => leg.agentId)),
    ),
    listingNameById: namesByIdsPart(
      tables.listings,
      unique(legs.map((leg) => leg.listingId)),
    ),
    rawAttendees: attendeesByIdsPart(attendeeIds, "attendee-or-servicing"),
  };
  // A name can change just before the driver opens the run sheet.
  const { rawAttendees, listingNameById, agentNameById } =
    await runWithPrimaryReads(() => readPage(parts));
  const people = uniqueBy((attendee: Attendee) => attendee.id)(rawAttendees);
  const attendeeById = byId(await decryptAttendees(people, privateKey, false));
  return { agentNameById, attendeeById, listingNameById };
};

/** Handle GET /admin/deliveries. The date scope is the module header's agent
 * pin for agents and the calendar picker for staff. */
const handleDeliveriesGet = deliveryPage(async (session, request) => {
  const flash = getFlash();
  const staff = isStaffRole(session.adminLevel);
  const agentIds = await userAgents.getIds(session.userId);
  if (agentIds.length === 0) {
    return agentDeliveriesPage(
      [],
      {
        editTemplateHref: editTemplateHref(session),
        error: flash.error,
        noAgents: true,
        success: flash.success,
      },
      session,
      null,
    );
  }

  const today = todayDateInTz(settingsRead.timezone);
  // Only staff can open a different date. An agent's date and month params
  // are ignored, so a driver always sees just today and tomorrow.
  const selected = staff ? getDateFilter(request) : null;
  const viewMonth = staff ? getMonthFilter(request) : null;
  // The date filter validated its param, so a staff-selected value only
  // needs the brand. An agent's base is the clock's parsed today.
  const baseDate = selected
    ? parseDateStringOrThrow(selected, "the deliveries date filter")
    : today;
  const runDates = [baseDate, addDays(baseDate, 1)];
  const { legs, dates } = await readPage({
    dates: staff ? agentRunSheetDatesPart(agentIds) : knownPart(null),
    legs: agentRunSheetPart(agentIds, runDates),
  });

  const privateKey = await requireRequestPrivateKey();
  const lookups = legs.length ? await loadLegLookups(legs, privateKey) : null;
  const groups: DeliveryDayGroup[] = runDates.map((date) => ({
    bookings: lookups ? bookingsForDate(legs, date, lookups) : [],
    date,
  }));
  const days = await renderRunSheetDays(groups, {
    bodyTemplate: settingsRead.logisticsRunSheetBody,
    headingTemplate: settingsRead.logisticsRunSheetHeading,
    phonePrefix: settingsRead.phonePrefix,
    today,
  });
  const dateNav = dates
    ? { availableDates: selectableDates(dates), selected, today, viewMonth }
    : null;
  return agentDeliveriesPage(
    days,
    {
      editTemplateHref: editTemplateHref(session),
      error: flash.error,
      noAgents: false,
      success: flash.success,
    },
    session,
    dateNav,
  );
});

/** Whether a mark for `date` is allowed for the marking user. An agent only
 * ever sees today and tomorrow, so a mark from one can name only those two
 * days. Staff can open any date on the run sheet, so their date is left to
 * the query's per-day scoping (and agent ownership) to police. */
const markDateAllowed = (session: AuthSession, date: string): boolean => {
  if (isStaffRole(session.adminLevel)) return true;
  const today = todayDateInTz(settingsRead.timezone);
  return date === today || date === addDays(today, 1);
};

const isDoneFlag = isOneOf(["0", "1"]);

/** Handle POST /admin/deliveries/mark — toggle a leg done, scoped to the
 * agent's own logistics agents and to the run-sheet day it was shown on. */
const handleDeliveriesMark = (request: Request): Promise<Response> =>
  withAuth(request, DELIVERY_FORM, async (session, form) => {
    const attendeeId = parsePositiveInt(form.getString("attendeeId"));
    const listingId = parsePositiveInt(form.getString("listingId"));
    const kind = form.getString("kind");
    const date = form.getString("date");
    const flag = form.getString("done");
    const invalidFields =
      attendeeId === null ||
      listingId === null ||
      (kind !== "start" && kind !== "end") ||
      !isDoneFlag(flag) ||
      !isIsoDate(date);
    if (invalidFields || !markDateAllowed(session, date)) {
      return adminRedirect(
        "deliveries",
        {},
        t("deliveries.invalid_request"),
        false,
        { status: invalidFields ? 422 : 403 },
      );
    }

    const done = flag === "1";
    const agentIds = await userAgents.getIds(session.userId);
    const updated = await setLegDone(
      attendeeId,
      listingId,
      kind,
      date,
      done,
      agentIds,
    );
    if (!updated) {
      return adminRedirect("deliveries", {}, t("deliveries.not_yours"), false, {
        status: 403,
      });
    }
    return adminRedirect(
      "deliveries",
      {},
      done ? t("deliveries.marked_done") : t("deliveries.marked_not_done"),
      true,
    );
  });

export const adminHandlers = defineAdminRoutes({
  "GET /admin/deliveries": handleDeliveriesGet,
  "POST /admin/deliveries/mark": handleDeliveriesMark,
});
