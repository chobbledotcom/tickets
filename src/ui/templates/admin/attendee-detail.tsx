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
import type { BookingStock } from "#db/stock/booking-stock.ts";
import type { AttendeeBooking } from "#features/admin/attendee-form-dates.ts";
import type { LineAnswerRow } from "#features/admin/attendee-line-answers.ts";
import { compact, groupToMap, sumOf } from "#fp";
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import {
  formatRecordBookingRange,
  formatRecordDate,
} from "#shared/date-labels.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { type AnswerRow, answerRows } from "#templates/admin/answer-rows.ts";
import type { PreviousBooking } from "#templates/admin/attendee-page.tsx";
import { stockBookingId } from "#templates/admin/stock/booking-link.ts";
import { noQuantityIndicator } from "#templates/attendee-table/status.tsx";
import { Badge } from "#templates/components/badge.tsx";
import { KeyValueList, Panel } from "#templates/components/dashboard.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { colClass } from "#templates/components/table-columns.ts";
import {
  currencyColumn,
  quantityColumn,
  statusColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

/** The listing editor shows check-in and refund states together. */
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

/** A daily range or a fixed date. An undated listing has neither. */
export const bookingDateLabelOrNull = (
  booking: BookingPeriod,
): string | null => {
  if (booking.startAt) {
    return formatRecordBookingRange(booking.startAt, booking.endAt);
  }
  return booking.date ? formatRecordDate(booking.date) : null;
};

export const StockBookingSection = ({
  booking,
  bookingId,
  attendeeId,
  action,
  availability,
  children,
}: {
  booking: BookingPeriod & Pick<BookingStock, "listingName" | "quantity">;
  bookingId: number;
  attendeeId?: number;
  action?: Child;
  availability?: ((heading: Child) => Child) | undefined;
  children: Child;
}) => {
  const title = t("stock.booking.title", {
    id: String(bookingId),
    listing: booking.listingName,
  });
  const details = t("stock.booking.details", {
    count: booking.quantity,
    date: bookingDateLabelOrNull(booking) ?? t("stock.booking.no_date"),
  });
  const heading = (
    <div class="stock-booking-heading">
      <h4>{title}</h4>
      <p>
        {attendeeId === undefined
          ? details
          : t("stock.impact.attendee", { details, id: String(attendeeId) })}
      </p>
      {action}
    </div>
  );
  return (
    <section
      class="panel-subsection"
      data-booking-id={bookingId}
      id={stockBookingId(bookingId)}
    >
      {availability ? availability(heading) : heading}
      {children}
    </section>
  );
};

type BookingTableContext = {
  childNamesByParentId: Map<number, string[]>;
  nameByListingId: Map<number, string>;
};

const bookingCheckinBadge = ({ checkedIn, quantity }: AttendeeBooking) => {
  if (quantity === 0) return noQuantityIndicator();
  if (checkedIn === 0) return <Badge variant="danger">{t("common.no")}</Badge>;
  if (checkedIn === quantity) {
    return <Badge variant="ok">{t("common.yes")}</Badge>;
  }
  return <Badge variant="warning">{`${checkedIn}/${quantity}`}</Badge>;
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
        {booking.refunded && (
          <>
            {" "}
            <Badge variant="danger">{t("attendee_form.refunded")}</Badge>
          </>
        )}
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
      ? formatRecordBookingRange(booking.startAt, booking.endAt)
      : "—",
  ),
  quantityColumn("common.quantity", (booking) => booking.quantity),
  translatedTableColumn("attendee_form.checked_in", bookingCheckinBadge, {
    class: "checkin",
  }),
];

const bookingsTable = defineTable(bookingColumns);

export const AttendeeBookingsTable = ({
  bookings,
}: {
  bookings: AttendeeBooking[];
}): JSX.Element | null => {
  if (bookings.length === 0) return null;
  const totalQuantity = sumOf((b: AttendeeBooking) => b.quantity)(bookings);
  // A folded child row carries the parent listing it was chosen under. The
  // parent is in this same order, so resolve its name from the row set.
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

const totalPlaces = sumOf(
  (item: PreviousBooking["items"][number]) => item.quantity,
);
const totalCheckedIn = sumOf(
  (item: PreviousBooking["items"][number]) => item.checkedIn,
);

const orderHistoryColumns: readonly TableColumn<PreviousBooking>[] = [
  translatedTableColumn("terms.ticket", (order) => (
    <a href={`/admin/attendees/${order.attendeeId}`}>#{order.attendeeId}</a>
  )),
  translatedTableColumn("common.registered", (order) =>
    formatRecordDate(order.created),
  ),
  translatedTableColumn("attendee_form.col_items", (order) =>
    order.items.map((item, index) => (
      <span key={item.listingId}>
        {index > 0 ? ", " : ""}
        <a href={`/admin/listing/${item.listingId}`}>{item.name}</a>
      </span>
    )),
  ),
  quantityColumn("common.quantity", (order) => totalPlaces(order.items)),
  translatedTableColumn(
    "attendee_form.checked_in",
    (order) => `${totalCheckedIn(order.items)}/${totalPlaces(order.items)}`,
    { class: "checkin" },
  ),
  statusColumn("common.status", (order) => order.statusName ?? "—"),
  currencyColumn("attendee_form.col_value", (order) => order.totalValue),
];

const orderHistoryTable = defineTable(orderHistoryColumns);

/** The detail limit does not apply to the count in the footer. */
export const AttendeeOrderHistoryTable = ({
  rows,
  total,
}: {
  rows: PreviousBooking[];
  total: number;
}): JSX.Element | null =>
  rows.length > 0 ? (
    <Panel
      flush
      footer={
        rows.length < total
          ? t("attendee_detail.past_orders_shown", {
              shown: rows.length,
              total,
            })
          : undefined
      }
      title={t("attendee_detail.past_orders")}
    >
      {renderTable(orderHistoryTable, rows)}
    </Panel>
  ) : null;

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
