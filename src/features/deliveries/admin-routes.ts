import * as v from "valibot";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { attendeesByIdsPart } from "#db/attendees/queries.ts";
import { knownPart, readPage } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  deliveryStockPart,
  type EvaluatedStockLine,
} from "#db/stock/booking-stock.ts";
import { deliveryHandOver } from "#db/stock/handover.ts";
import { userAgents } from "#db/user-agents.ts";
import { getDateFilter, getMonthFilter } from "#features/admin/actions.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { handoverFlashMessage } from "#features/attendees/reservations.ts";
import { type AuthSession, deliveryPage } from "#features/auth/index.ts";
import { redirect } from "#features/http/response.ts";
import { featureRoutes, gatedPostAt } from "#features/http/route-gates.ts";
import {
  type AgentRunLeg,
  readUserRunSheet,
  setLegDone,
} from "#features/logistics/run-sheet-db.ts";
import { singleFields } from "#features/stock/form-input.ts";
import { byId, requiredMapValue, unique, uniqueBy } from "#fp";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface/index.ts";
import { addDays } from "#shared/dates/index.ts";
import type { FormParams } from "#shared/forms/data.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  DeliveryStockForm,
  type HandoverCommand,
  handoverEventAndTargets,
} from "#shared/stock/booking-availability.ts";
import { todayDateInTz } from "#shared/timezone/index.ts";
import {
  type DateString,
  parseDateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { selectableDates } from "#templates/date-picker.tsx";
import { type Attendee, isStaffRole } from "#types";
import {
  type DeliveryBookingView,
  type DeliveryDayGroup,
  type DeliveryStockLine,
  renderRunSheetDays,
} from "./run-sheet.tsx";
import { agentDeliveriesPage } from "./templates.tsx";

/**
 * Delivery run sheet routes.
 *
 * `/admin/deliveries` shows the drop-offs and collections for the logistics
 * agents a user drives, with a per-leg done toggle and warehouse stock
 * handover. An agent-class user is sent here as their only page and is pinned
 * to today and tomorrow. Owners and managers reach it from the Calendar
 * submenu and can open any date (and the day after it).
 */

/** Lookups used to flesh out a bare run-sheet leg into a display row. */
type LegLookups = {
  agentNameById: Map<number, string>;
  attendeeById: Map<number, Attendee>;
  listingNameById: Map<number, string>;
  stockByLine: ReadonlyMap<number, EvaluatedStockLine>;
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

const bookingStockLines = (
  bookingLegs: readonly AgentRunLeg[],
  lookups: LegLookups,
): DeliveryStockLine[] => {
  const rowIds = unique(
    bookingLegs.flatMap((leg) => leg.listingAttendeeIds),
  ).filter((rowId) => lookups.stockByLine.has(rowId));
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
    const allowedEvents: HandoverCommand["action"][] = [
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

/** Group one date's legs into bookings, ordered by earliest time then listing. */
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

/** Where the owner edits the run-sheet templates. Null for viewers who cannot. */
const editTemplateHref = (session: AuthSession): string | null =>
  session.adminLevel === "owner" && settingsRead.features.logistics
    ? "/admin/logistics/run-sheet"
    : null;

const loadLegLookups = async (
  legs: AgentRunLeg[],
  today: DateString,
): Promise<LegLookups> => {
  const attendeeIds = unique(legs.map((leg) => leg.attendeeId));
  const listingIds = unique(legs.map((leg) => leg.listingId));
  const customerLegs = legs.filter((leg) => leg.isCustomer);
  const customerBookingIds = unique(
    customerLegs.flatMap((leg) => leg.listingAttendeeIds),
  );
  const customerListingIds = unique(customerLegs.map((leg) => leg.listingId));
  const parts = {
    agentNameById: namesByIdsPart(
      tables.logistics_agents,
      unique(legs.map((leg) => leg.agentId)),
    ),
    listingNameById: namesByIdsPart(tables.listings, listingIds),
    rawAttendees: attendeesByIdsPart(attendeeIds, "attendee-or-servicing"),
    stockByLine:
      settingsRead.features.warehouse && customerBookingIds.length
        ? deliveryStockPart(customerBookingIds, customerListingIds, today)
        : knownPart(new Map<number, EvaluatedStockLine>()),
  };
  // A name or stock claim can change just before the driver opens the sheet.
  const { rawAttendees, listingNameById, agentNameById, stockByLine } =
    await runWithPrimaryReads(() => readPage(parts));
  const people = uniqueBy((attendee: Attendee) => attendee.id)(rawAttendees);
  const attendeeById = byId(await decryptAttendees(people, false));
  return { agentNameById, attendeeById, listingNameById, stockByLine };
};

/** Handle GET /admin/deliveries. */
const handleDeliveriesGet = deliveryPage(async (session, request) => {
  const staff = isStaffRole(session.adminLevel);
  const today = todayDateInTz(settingsRead.timezone);
  // Only staff can open a different date. An agent stays on today and tomorrow.
  const selected = staff ? getDateFilter(request) : null;
  const viewMonth = staff ? getMonthFilter(request) : null;
  const baseDate = selected
    ? parseDateStringOrThrow(selected, "the deliveries date filter")
    : today;
  const runDates = [baseDate, addDays(baseDate, 1)] as const;
  const { legs, dates, noAgents } = await readUserRunSheet(
    session.userId,
    runDates,
    staff,
  );
  if (noAgents) {
    return agentDeliveriesPage(
      [],
      {
        editTemplateHref: editTemplateHref(session),
        noAgents,
      },
      null,
    );
  }

  const lookups = legs.length ? await loadLegLookups(legs, today) : null;
  const groups: DeliveryDayGroup[] = runDates.map((date) => ({
    bookings: lookups ? bookingsForDate(legs, date, lookups) : [],
    date,
  }));
  const days = await renderRunSheetDays(groups, {
    bodyTemplate: settingsRead.logisticsRunSheetBody,
    headingTemplate: settingsRead.logisticsRunSheetHeading,
    phonePrefix: settingsRead.phonePrefix,
    selectedDate: selected ? baseDate : null,
    today,
  });
  const dateNav = dates
    ? { availableDates: selectableDates(dates), selected, today, viewMonth }
    : null;
  return agentDeliveriesPage(
    days,
    {
      editTemplateHref: editTemplateHref(session),
      noAgents: false,
    },
    dateNav,
  );
});

/** Agents can act only on today and tomorrow. Staff rely on per-day leg scoping. */
const markDateAllowed = (session: AuthSession, date: string): boolean => {
  if (isStaffRole(session.adminLevel)) return true;
  const today = todayDateInTz(settingsRead.timezone);
  return date === today || date === addDays(today, 1);
};

const staffSelectedDate = (
  session: AuthSession,
  form: FormParams,
): DateString | null =>
  isStaffRole(session.adminLevel) && form.getAll("selectedDate").length === 1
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
  level?: "warning",
): Response =>
  redirect(
    deliveriesPath(selectedDate),
    message,
    ok,
    level ? { level } : undefined,
  );

const invalidDelivery = (selectedDate: DateString | null): Response =>
  deliveriesRedirect(false, t("deliveries.invalid_request"), selectedDate);

const deliveryPost =
  (route: "deliveriesMark" | "deliveriesStock") =>
  (
    handle: (
      session: AuthSession,
      form: FormParams,
      selectedDate: DateString | null,
    ) => Promise<Response>,
  ) =>
    gatedPostAt(route)((session, form) =>
      handle(session, form, staffSelectedDate(session, form)),
    );

/** Handle POST /admin/deliveries/mark — toggle a leg done. */
const handleDeliveriesMark = deliveryPost("deliveriesMark")(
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
      return invalidDelivery(selectedDate);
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

/** Handle POST /admin/deliveries/stock — check out or return scoped to leg. */
const handleDeliveriesStock = deliveryPost("deliveriesStock")(
  async (session, form, selectedDate) => {
    const fields = singleFields(form);
    const parsed = fields ? v.safeParse(DeliveryStockForm, fields) : null;
    if (!parsed?.success) return invalidDelivery(selectedDate);
    const command = parsed.output;
    const date = parseDateStringOrThrow(
      command.date,
      "the delivery stock date",
    );
    if (!markDateAllowed(session, date)) {
      return invalidDelivery(selectedDate);
    }
    const { event, targets } = handoverEventAndTargets(command);
    const outcome = await deliveryHandOver(
      { date, userId: session.userId },
      event,
      targets,
    );
    if (outcome === "warehouse_disabled") {
      return deliveriesRedirect(
        false,
        t("stock.hold.error.warehouse_disabled"),
        selectedDate,
      );
    }
    if (outcome === "not_yours") {
      return deliveriesRedirect(false, t("deliveries.not_yours"), selectedDate);
    }
    if (outcome === "refused") {
      return deliveriesRedirect(
        false,
        t("stock.custody.conflict"),
        selectedDate,
      );
    }
    const message = handoverFlashMessage(
      command,
      outcome.name,
      outcome.warnings,
    );
    return deliveriesRedirect(
      true,
      message,
      selectedDate,
      outcome.warnings.length ? "warning" : undefined,
    );
  },
);

export const adminHandlers = defineAdminRoutes({
  "GET /admin/deliveries": handleDeliveriesGet,
  "POST /admin/deliveries/mark": handleDeliveriesMark,
  ...featureRoutes("warehouse", {
    "POST /admin/deliveries/stock": handleDeliveriesStock,
  }),
});
