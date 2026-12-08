/**
 * Attendee Overview record sheet: a sticky detail rail beside one reading
 * column. The rail carries identity, direct actions, headline metrics, and
 * contact metadata. The reading column puts the current order first and the
 * activity log last.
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
import { RecordActivityPanel } from "#templates/admin/activity-log.tsx";
import { AttendeeCheckins } from "#templates/admin/attendee-checkins.tsx";
import {
  AttendeeAnswersTable,
  AttendeeBookingsTable,
  AttendeeLineAnswersTable,
  AttendeeOrderHistoryTable,
  CheckinTriggerButton,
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
import { Badge } from "#templates/components/badge.tsx";
import {
  KeyValueList,
  Panel,
  RecordSheet,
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

/** Top-of-rail check-in metric: links straight to the check-in modal when the
 * order has places, or shows muted "No quantity" when it has none. */
const checkedInStat = (
  attendeeId: number,
  bookings: readonly AttendeeBooking[],
): StatItem => {
  const totalQuantity = sumOf((booking: AttendeeBooking) => booking.quantity)(
    bookings,
  );
  if (totalQuantity === 0) {
    return {
      label: t("attendee_form.checked_in"),
      value: <span class="muted">{t("admin.attendee_table.no_quantity")}</span>,
    };
  }
  const checkedIn = sumOf((booking: AttendeeBooking) => booking.checkedIn)(
    bookings,
  );
  const detail =
    checkedIn === 0
      ? undefined
      : checkedIn < totalQuantity
        ? t("attendee_form.checked_in_count", {
            count: checkedIn,
            total: totalQuantity,
          })
        : t("attendee_form.checked_in");
  return {
    detail,
    label: t("attendee_form.checked_in"),
    value: (
      <CheckinTriggerButton attendeeId={attendeeId} className="link-button">
        {`${checkedIn}/${totalQuantity}`}
      </CheckinTriggerButton>
    ),
  };
};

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

/** The payment summary: paid amount or Free, with a balance-due or refund note. */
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
    orderHref: null,
    orderValue: (
      <>
        {`#${attendee.id} `}
        <Badge>{t("attendee_detail.current_order_badge")}</Badge>
      </>
    ),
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
    <RecordSheet
      className="attendee-record"
      document={
        <>
          <AttendeeBookingsTable bookings={bookings} />
          {AttendeeLineAnswersTable(lineAnswers)}
          {AttendeeAnswersTable(atBooking)}
          <PaymentDetails
            attendee={attendee}
            refresh={paymentRefresh}
            showBalanceLink={isOwner}
          />
          <ContactHistory attendee={attendee} contactRecords={contactRecords} />
          <AttendeeOrderHistoryTable rows={orderRows} />
          <RecordActivityPanel
            allHref={`/admin/attendees/${attendee.id}/activity`}
            entries={activity}
            title={t("attendee_detail.recent_activity")}
          />
        </>
      }
      rail={
        <>
          <div class="record-sheet-identity">
            <h2>
              {attendee.name}
              {pendingNotificationBadges(attendee)}
            </h2>
            {attendee.email && (
              <a href={`mailto:${attendee.email}`}>{attendee.email}</a>
            )}
          </div>
          <div class="record-sheet-actions">
            <AttendeeCheckins attendeeId={attendee.id} bookings={bookings} />
            <SendEmailAction attendee={attendee} isOwner={isOwner} />
          </div>
          <StatStrip
            items={[
              checkedInStat(attendee.id, bookings),
              paymentStat(attendee, isOwner),
              ...checkoutStats(attendee, previousBookings),
            ]}
          />
          {detailRows.length > 0 && (
            <Panel title={t("attendee_form.details_heading")}>
              <KeyValueList items={summaryItems(detailRows)} />
            </Panel>
          )}
        </>
      }
    />
  );
};
