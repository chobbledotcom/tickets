import * as v from "valibot";
import {
  defineAdminRoutes,
  destinationRoutes,
} from "#routes/admin/route-tables.ts";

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
import { getAttendeesByIds } from "#db/attendees/queries.ts";
import { getAllListings } from "#db/listings/records.ts";
import { logisticsAgents } from "#db/logistics-agents.ts";
import {
  type AgentRunLeg,
  getAgentRunSheet,
  getAgentRunSheetDates,
  setLegDone,
} from "#db/logistics-run-sheet.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  type OrderStockLine,
  readDeliveryStock,
} from "#db/stock/allocations/handover.ts";
import { userAgents } from "#db/user-agents.ts";
import { byId, fieldById, requiredMapValue, unique, uniqueBy } from "#fp";
import { t } from "#i18n";
import { getDateFilter, getMonthFilter } from "#routes/admin/actions.ts";
import { applyAllocationTransitionRedirect } from "#routes/admin/stock/link-actions.ts";
import { type AuthSession, deliveryPage } from "#routes/auth.ts";
import { redirect } from "#routes/response.ts";
import { gatedPostAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { addDays } from "#shared/dates.ts";
import { getFlash } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { formatAllocateError } from "#shared/records/stock-allocations.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { readAllocationTransitionForm } from "#shared/stock/allocations/wire.ts";
import {
  type DeliveryAllocationEvent,
  DeliveryAllocationEventSchema,
} from "#shared/stock/machines.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import {
  type DateString,
  parseDateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import {
  type DeliveryBookingView,
  type DeliveryDayGroup,
  renderRunSheetDays,
} from "#templates/admin/deliveries/run-sheet.tsx";
import {
  agentDeliveriesPage,
  type DeliveriesDateNav,
} from "#templates/admin/deliveries.tsx";
import {
  type DatePickerDate,
  selectableDates,
} from "#templates/date-picker.tsx";
import { type Attendee, isStaffRole } from "#types";

/** Lookups used to flesh out a bare run-sheet leg into a display row. */
type LegLookups = {
  stockByLine: ReadonlyMap<number, OrderStockLine>;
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

const bookingRowIds = (legs: readonly AgentRunLeg[]) =>
  unique(legs.flatMap((leg) => leg.listingAttendeeIds));

const bookingStockLines = (
  bookingLegs: readonly AgentRunLeg[],
  lookups: LegLookups,
) => {
  const rowIds = bookingRowIds(bookingLegs).filter((rowId) =>
    lookups.stockByLine.has(rowId),
  );
  if (rowIds.length === 0) return [];
  const startRows = new Set(
    bookingLegs
      .filter((leg) => leg.kind === "start")
      .flatMap((leg) => leg.listingAttendeeIds),
  );
  const endRows = new Set(
    bookingLegs
      .filter((leg) => leg.kind === "end")
      .flatMap((leg) => leg.listingAttendeeIds),
  );
  return rowIds.map((rowId) => {
    const allowedEvents: DeliveryAllocationEvent[] = [
      ...(startRows.has(rowId) ? (["check_out"] as const) : []),
      ...(endRows.has(rowId) ? (["return"] as const) : []),
    ];
    return { ...requiredMapValue(lookups.stockByLine, rowId), allowedEvents };
  });
};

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
    stockLines: bookingStockLines(bookingLegs, lookups),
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

const buildGroups = (
  legs: AgentRunLeg[],
  baseDate: DateString,
  tomorrow: DateString,
  lookups: LegLookups,
): DeliveryDayGroup[] => [
  { bookings: bookingsForDate(legs, baseDate, lookups), date: baseDate },
  { bookings: bookingsForDate(legs, tomorrow, lookups), date: tomorrow },
];

/** Where the owner edits the run-sheet templates. Null for every viewer who
 * cannot open advanced settings, so no forbidden link renders. */
const editTemplateHref = (session: AuthSession): string | null =>
  session.adminLevel === "owner" && settingsRead.features.logistics
    ? "/admin/logistics/run-sheet"
    : null;

const EMPTY_LEG_LOOKUPS: LegLookups = {
  agentNameById: new Map(),
  attendeeById: new Map(),
  listingNameById: new Map(),
  stockByLine: new Map(),
};

const deliveryStock = async (legs: AgentRunLeg[], today: DateString) => {
  if (!settingsRead.features.warehouse)
    return new Map<number, OrderStockLine>();
  return readDeliveryStock({
    lineIds: bookingRowIds(legs),
    listingIds: unique(legs.map((leg) => leg.listingId)),
    timezone: settingsRead.timezone,
    today,
  });
};

const loadLegLookups = async (
  legs: AgentRunLeg[],
  today: DateString,
): Promise<LegLookups> => {
  if (legs.length === 0) return EMPTY_LEG_LOOKUPS;
  const attendeeIds = unique(legs.map((leg) => leg.attendeeId));
  const [rawAttendees, listings, agents, stockByLine, privateKey] =
    await Promise.all([
      getAttendeesByIds(attendeeIds, "attendee-or-servicing"),
      getAllListings(),
      logisticsAgents.getAll(),
      deliveryStock(legs, today),
      requireRequestPrivateKey(),
    ]);
  const decrypted = await decryptAttendees(rawAttendees, privateKey);
  const attendeeById = byId(
    uniqueBy((attendee: Attendee) => attendee.id)(decrypted),
  );
  return {
    agentNameById: fieldById("name")(agents),
    attendeeById,
    listingNameById: fieldById("name")(listings),
    stockByLine,
  };
};

/** Build the staff date picker for the run sheet: every date the user's agents
 * have a delivery on is a selectable link. It uses the same calendar component
 * as the calendar page. Agents never see it, so this only runs for staff. */
const buildDateNav = async (
  agentIds: number[],
  today: string,
  selected: string | null,
  viewMonth: string | null,
): Promise<DeliveriesDateNav> => {
  const deliveryDates = await getAgentRunSheetDates(agentIds);
  const availableDates: DatePickerDate[] = selectableDates(deliveryDates);
  return { availableDates, selected, today, viewMonth };
};

const deliveryToday = () => todayDateInTz(settingsRead.timezone);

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

  const today = deliveryToday();
  // Only staff can open a different date. An agent's date and month params
  // are ignored, so a driver always sees just today and tomorrow.
  const selected = staff ? getDateFilter(request) : null;
  const viewMonth = staff ? getMonthFilter(request) : null;
  // The date filter validated its param, so a staff-selected value only
  // needs the brand. An agent's base is the clock's parsed today.
  const baseDate = selected
    ? parseDateStringOrThrow(selected, "the deliveries date filter")
    : today;
  const tomorrow = addDays(baseDate, 1);
  const [legs, dateNav] = await Promise.all([
    getAgentRunSheet(agentIds, [baseDate, tomorrow]),
    staff ? buildDateNav(agentIds, today, selected, viewMonth) : null,
  ]);
  const lookups = await loadLegLookups(legs, today);
  const groups = buildGroups(legs, baseDate, tomorrow, lookups);
  const days = await renderRunSheetDays(groups, {
    bodyTemplate: settingsRead.logisticsRunSheetBody,
    headingTemplate: settingsRead.logisticsRunSheetHeading,
    phonePrefix: settingsRead.phonePrefix,
    selectedDate: selected ? baseDate : null,
    today,
  });
  return agentDeliveriesPage(
    days,
    {
      editTemplateHref: editTemplateHref(session),
      error: flash.error,
      noAgents: false,
      showReturnLocations: staff && settingsRead.features.warehouse,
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
  const today = deliveryToday();
  return date === today || date === addDays(today, 1);
};

const selectedDateFor = (
  session: AuthSession,
  form: FormParams,
): DateString | null =>
  isStaffRole(session.adminLevel)
    ? parseDateString(form.getString("selectedDate"))
    : null;

const deliveriesPath = (selectedDate: DateString | null): string => {
  const base = adminPath("deliveries", {});
  return selectedDate === null ? base : `${base}?date=${selectedDate}`;
};

const deliveriesRedirect = (
  ok: boolean,
  message: string,
  selectedDate: DateString | null,
): Response => redirect(deliveriesPath(selectedDate), message, ok);

const deliveryPost = (
  route: "deliveriesMark" | "deliveriesStock",
  run: (
    session: AuthSession,
    form: FormParams,
    selectedDate: DateString | null,
  ) => Promise<Response>,
) =>
  gatedPostAt(route)((session, form) =>
    run(session, form, selectedDateFor(session, form)),
  );

/** Handle POST /admin/deliveries/mark — toggle a leg done, scoped to the
 * agent's own logistics agents and to the run-sheet day it was shown on. */
const handleDeliveriesMark = deliveryPost(
  "deliveriesMark",
  async (session, form, selectedDate) => {
    const attendeeId = form.getOptionalInt("attendeeId");
    const listingId = form.getOptionalInt("listingId");
    const kind = form.getString("kind");
    const date = form.getString("date");
    const done = form.getFlag("done");
    if (
      attendeeId === null ||
      listingId === null ||
      (kind !== "start" && kind !== "end") ||
      !markDateAllowed(session, date)
    ) {
      return deliveriesRedirect(
        false,
        t("deliveries.invalid_request"),
        selectedDate,
      );
    }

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
      return deliveriesRedirect(false, t("deliveries.not_yours"), selectedDate);
    }
    return deliveriesRedirect(
      true,
      done ? t("deliveries.marked_done") : t("deliveries.marked_not_done"),
      selectedDate,
    );
  },
);

const handleDeliveriesStock = deliveryPost(
  "deliveriesStock",
  (session, form, selectedDate) => {
    const date = parseDateString(form.getString("date"));
    const read = readAllocationTransitionForm(form);
    if (date === null || !markDateAllowed(session, date) || !read.ok) {
      return Promise.resolve(
        deliveriesRedirect(
          false,
          t("deliveries.invalid_request"),
          selectedDate,
        ),
      );
    }
    const { event, targets } = read.value;
    if (!v.is(DeliveryAllocationEventSchema, event)) {
      return Promise.resolve(
        deliveriesRedirect(false, t("deliveries.not_yours"), selectedDate),
      );
    }
    return applyAllocationTransitionRedirect(
      { deliveryScope: { date, userId: session.userId }, event, targets },
      deliveriesPath(selectedDate),
      (error) =>
        error.code === "not_yours"
          ? t("deliveries.not_yours")
          : formatAllocateError(error),
    );
  },
);

export const adminHandlers = defineAdminRoutes(
  destinationRoutes({
    deliveries: { get: handleDeliveriesGet },
    deliveriesMark: { post: handleDeliveriesMark },
    deliveriesStock: { post: handleDeliveriesStock },
  }),
);
