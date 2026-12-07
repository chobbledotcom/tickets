// effects: pure
/**
 * Read-only attendee views shown at the top of the edit attendee page.
 *
 * `AttendeeDetail` is the single-attendee counterpart to the multi-attendee
 * `AttendeeTable`: instead of one row per attendee it lays a single attendee's
 * details out vertically as a key/value table. `AttendeeAnswersTable` renders
 * the attendee's custom-question answers, and `AttendeeLogSection` wraps the
 * shared activity-log table (filtered to this attendee) in a collapsed
 * details/summary disclosure.
 */

import type { BookedAnswer } from "#db/question-types.ts";
import { compact, groupToMap, sumOf } from "#fp";
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AttendeeBooking } from "#routes/admin/attendee-form-dates.ts";
import type { LineAnswerRow } from "#routes/admin/attendee-line-answers.ts";
import { formatCurrency } from "#shared/currency.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { type AnswerRow, answerRows } from "#templates/admin/answer-rows.ts";
import { Badge } from "#templates/components/badge.tsx";
import { KeyValueList, Panel } from "#templates/components/dashboard.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { colClass } from "#templates/components/table-columns.ts";
import {
  datetimeColumn,
  formattedColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

/**
 * "Checked in" / "Refunded" status badges for a booking, or null when neither
 * applies. Shared by the read-only bookings summary and the listing-editor rows.
 * A part booking names its count, so "2 of 3" cannot read as fully arrived.
 */
export const BookingStatusBadges = ({
  checkedIn,
  quantity,
  refunded,
}: {
  checkedIn: number;
  quantity: number;
  refunded: boolean;
}): JSX.Element | null => {
  const badges = compact([
    checkedIn > 0 ? (
      <Badge>
        {checkedIn < quantity
          ? t("attendee_form.checked_in_count", {
              count: checkedIn,
              total: quantity,
            })
          : t("attendee_form.checked_in")}
      </Badge>
    ) : null,
    refunded ? (
      <Badge variant="danger">{t("attendee_form.refunded")}</Badge>
    ) : null,
  ]);
  return badges.length > 0 ? (
    <div class="muted small">
      <Raw html={badges.join(" ")} />
    </div>
  ) : null;
};

/**
 * The muted "(inactive)" marker shown after an inactive listing's name, or
 * nothing when the listing is active. Shared by the read-only bookings summary
 * and the listing-editor rows; `leadingSpace` adds a space before the marker
 * for callers that render it inline right after the name.
 */
export const InactiveNote = ({
  active,
  leadingSpace,
}: {
  active: boolean;
  leadingSpace?: boolean;
}): JSX.Element | null =>
  active ? null : (
    <span class="muted small">
      {leadingSpace ? " " : ""}({t("common.inactive")})
    </span>
  );

type BookingTableContext = {
  childNamesByParentId: Map<number, string[]>;
  nameByListingId: Map<number, string>;
};

const bookingColumns: readonly TableColumn<
  AttendeeBooking,
  BookingTableContext
>[] = [
  translatedTableColumn("terms.listing", (booking, context) => {
    // The add-on names hang off this row's own listing id, and the map holds
    // an entry only for a parent that has children.
    const childNames = context.childNamesByParentId.get(booking.listingId);
    return (
      <>
        <a href={`/admin/listing/${booking.listingId}`}>
          {booking.listingName}
        </a>
        <InactiveNote active={booking.listingActive} leadingSpace />
        {booking.parentListingId > 0 ? (
          <div class="muted small">
            {t("attendee_detail.addon_under", {
              parent:
                context.nameByListingId.get(booking.parentListingId) ??
                `#${booking.parentListingId}`,
            })}
          </div>
        ) : null}
        {childNames ? (
          <div class="muted small">
            {t("attendee_detail.includes_addon", {
              children: childNames.join(", "),
            })}
          </div>
        ) : null}
      </>
    );
  }),
  translatedTableColumn("common.date", (booking) =>
    booking.startAt
      ? formatDateRangeLabel(booking.startAt, booking.endAt)
      : "—",
  ),
  translatedTableColumn("common.quantity", (booking) => booking.quantity, {
    class: "quantity",
  }),
  translatedTableColumn(
    "common.status",
    (booking) =>
      BookingStatusBadges({
        checkedIn: booking.checkedIn,
        quantity: booking.quantity,
        refunded: booking.refunded,
      }) ?? "—",
    { class: "status" },
  ),
];

const bookingsTable = defineTable(bookingColumns);

/**
 * Read-only summary of the listings an attendee currently books, shown as a
 * table near the top of the edit page: one row per booking with its quantity,
 * dates (for daily listings), and check-in / refund status, plus a total ticket
 * count. Returns null when nothing is booked so the caller can drop the section.
 */
export const AttendeeBookingsTable = ({
  bookings,
}: {
  bookings: AttendeeBooking[];
}): JSX.Element | null => {
  if (bookings.length === 0) return null;
  const totalQuantity = sumOf((b: AttendeeBooking) => b.quantity)(bookings);
  // A folded child row carries the parent listing it was chosen under; the
  // parent is booked in this same order, so resolve its name from the row set.
  const nameByListingId = new Map(
    bookings.map((b) => [b.listingId, b.listingName]),
  );
  // The reverse link: each parent's chosen add-on children, so the parent row
  // shows what was folded under it (usability #5).
  const childNamesByParentId = groupToMap(
    (booking: AttendeeBooking) => booking.parentListingId,
    (booking: AttendeeBooking) => booking.listingName,
  )(bookings.filter((booking) => booking.parentListingId > 0));
  return (
    <Panel flush title={t("attendee_detail.this_order")}>
      {renderTable(bookingsTable, bookings, {
        context: {
          childNamesByParentId,
          nameByListingId,
        },
        foot: (
          <tr>
            <th colspan="2" scope="row">
              {t("attendee_detail.total")}
            </th>
            <td class={colClass("quantity")}>{totalQuantity}</td>
            <td />
          </tr>
        ),
      })}
    </Panel>
  );
};

/** Shared button that opens the Manage check-ins modal for an attendee. */
export const CheckinTriggerButton = ({
  attendeeId,
  children,
  className,
}: {
  attendeeId: number;
  children: Child;
  className: string;
}): JSX.Element => (
  <button
    class={className}
    data-attendee-checkins={attendeeId}
    data-attendee-checkins-title={t("attendee_checkins.title")}
    type="button"
  >
    {children}
  </button>
);

/** One row per order in the customer's order history. */
export type OrderHistoryRow = {
  checkedIn: number;
  checkinsAttendeeId: number | null;
  created: string;
  invoiceHref: string | null;
  invoiceLabel: string | null;
  items: readonly { listingId: number; name: string }[];
  orderHref: string | null;
  orderValue: Child;
  quantity: number;
  statusName: string | null;
  totalValue: number;
};

const orderHistoryColumns: readonly TableColumn<OrderHistoryRow>[] = [
  translatedTableColumn("terms.ticket", (order) =>
    order.orderHref === null ? (
      order.orderValue
    ) : (
      <a href={order.orderHref}>{order.orderValue}</a>
    ),
  ),
  datetimeColumn("common.registered", (order) => order.created),
  translatedTableColumn("attendee_form.col_items", (order) =>
    order.items.length === 0
      ? "—"
      : order.items.map((item, index) => (
          <span key={item.listingId}>
            {index > 0 ? ", " : ""}
            <a href={`/admin/listing/${item.listingId}`}>{item.name}</a>
          </span>
        )),
  ),
  translatedTableColumn("common.quantity", (order) => order.quantity, {
    class: "quantity",
  }),
  translatedTableColumn(
    "attendee_form.checked_in",
    (order) =>
      order.checkinsAttendeeId === null || order.quantity === 0 ? (
        `${order.checkedIn}/${order.quantity}`
      ) : (
        <CheckinTriggerButton
          attendeeId={order.checkinsAttendeeId}
          className="link-button"
        >
          {`${order.checkedIn}/${order.quantity}`}
        </CheckinTriggerButton>
      ),
    { class: "checkin" },
  ),
  translatedTableColumn("common.status", (order) => order.statusName ?? "—", {
    class: "status",
  }),
  translatedTableColumn(
    "entity.invoice",
    (order) =>
      order.invoiceHref !== null && order.invoiceLabel !== null ? (
        <a href={order.invoiceHref}>{order.invoiceLabel}</a>
      ) : (
        "—"
      ),
    { class: "invoice" },
  ),
  formattedColumn(
    "attendee_form.col_value",
    (order) => formatCurrency(order.totalValue),
    { class: "amount" },
  ),
];

const orderHistoryTable = defineTable(orderHistoryColumns);

/** The customer's orders, one row for each. */
type OrderHistoryTableProps = { rows: OrderHistoryRow[] };

export const AttendeeOrderHistoryTable = ({
  rows,
}: OrderHistoryTableProps): JSX.Element => (
  <Panel flush title={t("terms.bookings")}>
    {renderTable(orderHistoryTable, rows)}
  </Panel>
);

/** A headed card of answers, one row for each, with its notes under it. */
const answersBlock = (
  heading: string,
  rows: readonly AnswerRow[],
): JSX.Element => (
  <Panel title={heading}>
    <KeyValueList
      items={rows.map((row) => ({
        label: row.question,
        value: (
          <>
            {row.answer}
            {row.notes.map((note) => (
              <>
                <br />
                <small>{note}</small>
              </>
            ))}
          </>
        ),
      }))}
    />
  </Panel>
);

/**
 * The attendee's answers to custom questions, one row per answered question,
 * with a note under any answer that differs from the booking. Returns null
 * when there is nothing to show, so the caller can drop the section.
 */
export const AttendeeAnswersTable = (
  atBooking: readonly BookedAnswer[],
): JSX.Element | null => {
  const rows = answerRows(atBooking);
  return rows.length === 0
    ? null
    : answersBlock(t("attendee_detail.answers"), rows);
};

/** One row per listing answer, including originals for a question
 * or line that was removed. */
export const AttendeeLineAnswersTable = (
  rows: readonly LineAnswerRow[],
): JSX.Element | null =>
  rows.length === 0
    ? null
    : answersBlock(
        t("attendee_detail.line_answers"),
        rows.map(({ answer, name, notes }) => ({
          answer,
          notes,
          question: name,
        })),
      );
