// effects: pure
/**
 * The run sheet's editable day rendering.
 *
 * One day of the run sheet is two Liquid templates the owner can rewrite: the
 * heading, and the body under it. Values a person typed are escaped here. The
 * mark toggle, stock forms, and map/phone links travel as ready-made HTML.
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { addDays } from "#shared/dates/index.ts";
import { formatDateLabel } from "#shared/dates/labels.ts";
import { renderEditableTemplate } from "#shared/editable-template.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type { DateString } from "#shared/validation/date-string.ts";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { MapsLinks } from "#templates/components/maps-links.tsx";
import { PhoneLinks } from "#templates/components/phone-links.tsx";
import {
  DEFAULT_RUN_SHEET_BODY,
  DEFAULT_RUN_SHEET_HEADING,
} from "./run-sheet-defaults.ts";
import {
  bookingStockData,
  type DeliveryStockLine,
  selectedDateInput,
} from "./run-sheet-stock.tsx";

export type { DeliveryStockLine };

/** A single drop-off or collection job within a booking on the run sheet. */
export type DeliveryLegView = {
  kind: "start" | "end";
  /** Name of the logistics agent (van/crew) this leg belongs to. */
  agentName: string;
  /** Calendar date of this leg (YYYY-MM-DD), matching the run-sheet day. */
  date: string;
  /** Logistics time label ("" when unset). */
  time: string;
  done: boolean;
};

/** One booking on the run sheet, with its jobs for the day grouped together. */
export type DeliveryBookingView = {
  attendeeId: number;
  listingId: number;
  listingName: string;
  attendeeName: string;
  address: string;
  phone: string;
  /** The booking's ticket token — the id the customer can quote to confirm. */
  ticketToken: string;
  /** The jobs (drop-off and/or collection) for this booking on this day. */
  legs: DeliveryLegView[];
  /** Live customer booking stock lines belonging to this driver's legs. */
  stockLines?: readonly DeliveryStockLine[];
};

/** One run-sheet day: its calendar date and the bookings on it. */
export type DeliveryDayGroup = {
  date: DateString;
  bookings: DeliveryBookingView[];
};

/** A day ready to render: its heading and body, both from the templates. */
export type RunSheetDay = {
  heading: string;
  bodyHtml: string;
  /** True when the day has no bookings, so the page can say so once. */
  empty: boolean;
};

type DayRelative = "today" | "tomorrow" | "other";

type RunSheetLabels = {
  address: string;
  listing: string;
  name: string;
  nothing_scheduled: string;
  phone: string;
  stock: string;
  today: string;
  token: string;
  tomorrow: string;
};

/* jscpd:ignore-start -- static escaped i18n label map, not code */
const runSheetLabels = (): RunSheetLabels => ({
  address: escapeHtml(t("deliveries.address_label")),
  listing: escapeHtml(t("deliveries.listing_label")),
  name: escapeHtml(t("deliveries.name_label")),
  nothing_scheduled: escapeHtml(t("deliveries.nothing_scheduled")),
  phone: escapeHtml(t("deliveries.phone_label")),
  stock: escapeHtml(t("deliveries.stock_label")),
  today: escapeHtml(t("deliveries.today")),
  token: escapeHtml(t("deliveries.token_label")),
  tomorrow: escapeHtml(t("deliveries.tomorrow")),
});
/* jscpd:ignore-end */

type RunSheetLegData = {
  label: string;
  time: string;
  agent: string;
  done: boolean;
  mark_form: string;
};

type RunSheetBookingData = {
  name: string;
  listing: string;
  address: string;
  phone: string;
  token: string;
  maps_links: string;
  phone_links: string;
  legs: RunSheetLegData[];
  stock: ReturnType<typeof bookingStockData>["stock"];
  stock_bulk_form: string;
  stock_skus: string;
  stock_summary: string;
};

const legMarkForm = (
  booking: DeliveryBookingView,
  leg: DeliveryLegView,
  selectedDate: DateString | null,
): string =>
  String(
    <AdminPostForm
      action="/admin/deliveries/mark"
      class="delivery-mark"
      layout="inline"
    >
      {hiddenInputs([
        ["attendeeId", String(booking.attendeeId)],
        ["listingId", String(booking.listingId)],
        ["kind", leg.kind],
        ["date", leg.date],
        ["done", leg.done ? "0" : "1"],
      ])}
      {selectedDateInput(selectedDate)}
      <button type="submit">
        {leg.done ? t("deliveries.mark_not_done") : t("deliveries.mark_done")}
      </button>
    </AdminPostForm>,
  );

const legData = (
  booking: DeliveryBookingView,
  leg: DeliveryLegView,
  selectedDate: DateString | null,
): RunSheetLegData => ({
  agent: escapeHtml(leg.agentName),
  done: leg.done,
  label: escapeHtml(
    leg.kind === "start" ? t("deliveries.dropoff") : t("deliveries.collection"),
  ),
  mark_form: legMarkForm(booking, leg, selectedDate),
  time: escapeHtml(leg.time),
});

const bookingData = (
  booking: DeliveryBookingView,
  date: DateString,
  today: DateString,
  phonePrefix: string,
  selectedDate: DateString | null,
): RunSheetBookingData => ({
  address: escapeHtml(booking.address),
  legs: booking.legs.map((leg) => legData(booking, leg, selectedDate)),
  listing: escapeHtml(booking.listingName),
  maps_links:
    booking.address === "" ? "" : String(<MapsLinks query={booking.address} />),
  name: escapeHtml(booking.attendeeName),
  phone: escapeHtml(booking.phone),
  phone_links:
    booking.phone === ""
      ? ""
      : String(<PhoneLinks phone={booking.phone} phonePrefix={phonePrefix} />),
  ...bookingStockData(
    booking.attendeeId,
    booking.stockLines ?? [],
    date,
    today,
    selectedDate,
  ),
  token: escapeHtml(booking.ticketToken),
});

export type RunSheetTemplates = {
  bodyTemplate: string;
  headingTemplate: string;
};

type RenderOptions = RunSheetTemplates & {
  /** Country dialling prefix for the phone links. */
  phonePrefix: string;
  /** Staff-selected filter date (`?date=...`), or null for default view. */
  selectedDate?: DateString | null | undefined;
  /** The real today, so a day can read as Today or Tomorrow. */
  today: DateString;
};

const renderDay = async (
  group: DeliveryDayGroup,
  options: RenderOptions,
  labels: RunSheetLabels,
): Promise<RunSheetDay> => {
  const relative: DayRelative =
    group.date === options.today
      ? "today"
      : group.date === addDays(options.today, 1)
        ? "tomorrow"
        : "other";
  const dateLabel = escapeHtml(formatDateLabel(group.date));
  const selectedDate = options.selectedDate ?? null;
  const day = {
    bookings: group.bookings.map((booking) =>
      bookingData(
        booking,
        group.date,
        options.today,
        options.phonePrefix,
        selectedDate,
      ),
    ),
    date: group.date,
    date_label: dateLabel,
    relative,
  };
  const [heading, bodyHtml] = await Promise.all([
    renderEditableTemplate(
      {
        defaultTemplate: DEFAULT_RUN_SHEET_HEADING,
        template: options.headingTemplate,
      },
      { date: group.date, date_label: dateLabel, labels, relative },
    ),
    renderEditableTemplate(
      {
        defaultTemplate: DEFAULT_RUN_SHEET_BODY,
        template: options.bodyTemplate,
      },
      { day, labels },
    ),
  ]);
  return { bodyHtml, empty: group.bookings.length === 0, heading };
};

/** Render every day of the run sheet through the owner's templates. */
export const renderRunSheetDays = (
  groups: readonly DeliveryDayGroup[],
  options: RenderOptions,
): Promise<RunSheetDay[]> => {
  const labels = runSheetLabels();
  return Promise.all(groups.map((group) => renderDay(group, options, labels)));
};
