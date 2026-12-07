/**
 * Attendee Overview record sheet: a pinned detail rail beside one reading
 * column. The rail carries the identity and reference facts the shipped
 * Overview shows. The document carries its booking, answers, payment, contact
 * history, previous bookings, and activity. No field is new to this page.
 */

import type { ActivityLogEntry } from "#db/activity-log.ts";
import type { InvoiceSummary } from "#db/invoices.ts";
import type { BookedAnswer } from "#db/question-types.ts";
import { sumOf } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AttendeeBooking } from "#routes/admin/attendee-form-dates.ts";
import type { LineAnswerRow } from "#routes/admin/attendee-line-answers.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { formatCurrency } from "#shared/currency.ts";
import { INVOICE_STATUS_LABEL_KEYS } from "#shared/invoices/status.ts";
import { requireValue } from "#shared/required-value.ts";
import { ActivityLogTable } from "#templates/admin/activity-log.tsx";
import { AttendeeCheckins } from "#templates/admin/attendee-checkins.tsx";
import {
  AttendeeAnswersTable,
  AttendeeBookingsTable,
  AttendeeLineAnswersTable,
  AttendeeOrderHistoryTable,
  type OrderHistoryRow,
} from "#templates/admin/attendee-detail.tsx";
import { pendingNotificationBadges } from "#templates/admin/attendee-notification-badges.tsx";
import {
  ContactHistory,
  type ContactRecordsByChannel,
  type PreviousBooking,
  SendEmailAction,
} from "#templates/admin/attendee-page.tsx";
import {
  PaymentDetails,
  type PaymentRefreshControl,
  refundedOr,
} from "#templates/admin/attendees.tsx";
import type { SummaryRow } from "#templates/admin/entity-pages.tsx";
import {
  KeyValueList,
  Panel,
  type StatItem,
  StatStrip,
} from "#templates/components/dashboard.tsx";
import type { Attendee } from "#types";

export interface AttendeeOverviewProps {
  readonly activity: ActivityLogEntry[];
  readonly atBooking: readonly BookedAnswer[];
  readonly attendee: Attendee;
  readonly bookings: AttendeeBooking[];
  readonly contactRecords: ContactRecordsByChannel;
  readonly invoice: InvoiceSummary | null;
  readonly isOwner: boolean;
  readonly lineAnswers: readonly LineAnswerRow[];
  readonly paymentRefresh: PaymentRefreshControl;
  readonly previousBookings: PreviousBooking[];
  readonly statusName: string | null;
  readonly summaryRows: readonly SummaryRow[];
}

const summaryItems = (rows: readonly SummaryRow[]) =>
  rows.map((row) => ({
    external: row.external,
    href: row.href,
    label: t(row.labelKey),
    value: row.value,
  }));

/** The customer-level count and value: this order plus every earlier order the
 * same contact placed. The value sums each order's ticket value. */
const checkoutStats = (
  attendee: Attendee,
  previousBookings: readonly PreviousBooking[],
): StatItem[] => {
  const totalSpend =
    Number.parseInt(attendee.price_paid, 10) +
    sumOf((booking: PreviousBooking) => booking.totalValue)(previousBookings);
  return [
    {
      label: t("attendee_detail.checkouts"),
      value: String(previousBookings.length + 1),
    },
    {
      label: t("attendee_detail.total_spend"),
      value: formatCurrency(totalSpend),
    },
  ];
};

/** Wrap a balance-due note in a Ledger link for owners only (never render a
 * forbidden link). */
const balanceDueDetail = (
  attendeeId: number,
  text: string,
  isOwner: boolean,
): Child =>
  isOwner ? <a href={`/admin/attendees/${attendeeId}/ledger`}>{text}</a> : text;

/** The payment summary the shipped Overview shows: paid amount or Free, with
 * a balance-due or refund note. */
const paymentStat = (attendee: Attendee, isOwner: boolean): StatItem => {
  const paid = Number.parseInt(attendee.price_paid, 10);
  const owed = attendee.remaining_balance;
  return {
    detail: refundedOr(
      attendee.refunded,
      owed > 0
        ? balanceDueDetail(
            attendee.id,
            t("attendee_detail.balance_due", { amount: formatCurrency(owed) }),
            isOwner,
          )
        : undefined,
    ),
    label: t("attendee_detail.payment_stat_label"),
    value:
      paid > 0
        ? formatCurrency(attendee.price_paid)
        : t("attendee_detail.payment_free"),
  };
};

/** The Attendee Overview record sheet. */
export const AttendeeOverviewRecordSheet = ({
  activity,
  atBooking,
  attendee,
  bookings,
  contactRecords,
  invoice,
  isOwner,
  lineAnswers,
  paymentRefresh,
  previousBookings,
  statusName,
  summaryRows,
}: AttendeeOverviewProps): JSX.Element => {
  const detailRows = summaryRows.filter(
    (row) => row.labelKey !== "common.name" && row.labelKey !== "common.email",
  );
  const ticketRow = requireValue(
    summaryRows.find((row) => row.labelKey === "terms.ticket"),
    "The attendee summary has no ticket row",
  );
  const currentOrder: OrderHistoryRow = {
    checkedIn: sumOf((booking: AttendeeBooking) => booking.checkedIn)(bookings),
    checkinsAttendeeId: attendee.id,
    created: attendee.created,
    invoiceHref: invoice ? adminPath("invoice", { id: invoice.id }) : null,
    invoiceLabel: invoice
      ? `${invoice.id} — ${t(INVOICE_STATUS_LABEL_KEYS[invoice.status])}`
      : null,
    items: bookings.map((booking) => ({
      listingId: booking.listingId,
      name: booking.listingName,
    })),
    orderHref: ticketRow.href ?? null,
    orderValue: ticketRow.value,
    quantity: sumOf((booking: AttendeeBooking) => booking.quantity)(bookings),
    statusName,
    totalValue: Number.parseInt(attendee.price_paid, 10),
  };
  const previousOrders: OrderHistoryRow[] = previousBookings.map((booking) => ({
    checkedIn: sumOf<PreviousBooking["items"][number]>(
      (item) => item.checkedIn,
    )(booking.items),
    checkinsAttendeeId: null,
    created: booking.created,
    invoiceHref: null,
    invoiceLabel: null,
    items: booking.items.map((item) => ({
      listingId: item.listingId,
      name: item.name,
    })),
    orderHref: `/admin/attendees/${booking.attendeeId}`,
    orderValue: `#${booking.attendeeId}`,
    quantity: sumOf<PreviousBooking["items"][number]>((item) => item.quantity)(
      booking.items,
    ),
    statusName: booking.statusName,
    totalValue: booking.totalValue,
  }));
  const orderRows = [currentOrder, ...previousOrders].toSorted((left, right) =>
    right.created.localeCompare(left.created),
  );
  return (
    <div class="attendee-record">
      <aside class="attendee-record-rail">
        <div class="attendee-record-identity">
          <h2>
            {attendee.name}
            {pendingNotificationBadges(attendee)}
          </h2>
          {attendee.email && (
            <a href={`mailto:${attendee.email}`}>{attendee.email}</a>
          )}
        </div>
        <AttendeeCheckins attendeeId={attendee.id} bookings={bookings} />
        <SendEmailAction attendee={attendee} isOwner={isOwner} />
        <StatStrip
          items={[
            ...checkoutStats(attendee, previousBookings),
            paymentStat(attendee, isOwner),
          ]}
        />
        {detailRows.length > 0 && (
          <Panel title={t("attendee_form.details_heading")}>
            <KeyValueList items={summaryItems(detailRows)} />
          </Panel>
        )}
      </aside>
      <div class="attendee-record-document">
        <Panel
          className="attendee-activity"
          flush={activity.length > 0}
          title={t("attendee_detail.recent_activity")}
        >
          <ActivityLogTable entries={activity} />
          {activity.length > 0 && (
            <p class="muted small">
              <a href={`/admin/attendees/${attendee.id}/activity`}>
                {t("entity.view_all_activity")}
              </a>
            </p>
          )}
        </Panel>
        <ContactHistory attendee={attendee} contactRecords={contactRecords} />
        <PaymentDetails
          attendee={attendee}
          refresh={paymentRefresh}
          showBalanceLink={isOwner}
        />
        {AttendeeLineAnswersTable(lineAnswers)}
        {AttendeeAnswersTable(atBooking)}
        <AttendeeBookingsTable bookings={bookings} />
        <AttendeeOrderHistoryTable rows={orderRows} />
      </div>
    </div>
  );
};
