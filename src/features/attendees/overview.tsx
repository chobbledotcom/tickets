/** The attendee overview groups the open order, customer and order history. */

import type { ActivityLogEntry } from "#db/activity-log.ts";
import type { BookedAnswer } from "#db/question-types.ts";
import { CustomerReservations } from "#features/stock/customer-reservations.tsx";
import { sumOf } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { adminDestinationAllowed } from "#shared/admin-surface/index.ts";
import { formatCurrency } from "#shared/currency/index.ts";
import { RecordActivityPanel } from "#templates/admin/activity-log.tsx";
import type { SummaryRow } from "#templates/admin/entity-pages.tsx";
import {
  KeyValueList,
  Panel,
  RecordSheet,
  type StatItem,
  StatStrip,
} from "#templates/components/dashboard.tsx";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";
import { type Attendee, isOwnerRole } from "#types";
import { AttendeeCheckins } from "./checkins.tsx";
import {
  AttendeeAnswersTable,
  AttendeeBookingsTable,
  AttendeeLineAnswersTable,
  AttendeeOrderHistoryTable,
  CheckinTriggerButton,
} from "./detail.tsx";
import type { AttendeeBooking } from "./form-dates.ts";
import type { LineAnswerRow } from "./line-answers.ts";
import {
  ContactHistory,
  type ContactRecordsByChannel,
  type PreviousBooking,
  SendEmailAction,
} from "./page.tsx";
import type { CustomerReservation } from "./reservation-data.ts";
import {
  PaymentDetails,
  type PaymentRefreshControl,
  refundedOr,
} from "./templates.tsx";

export interface AttendeeOverviewProps {
  readonly activity: ActivityLogEntry[];
  readonly atBooking: readonly BookedAnswer[];
  readonly attendee: Attendee;
  readonly bookings: AttendeeBooking[];
  readonly contactRecords: ContactRecordsByChannel;
  readonly customerRows: SummaryRow[];
  readonly lineAnswers: readonly LineAnswerRow[];
  readonly orderRows: SummaryRow[];
  readonly pastOrderCount: number;
  readonly pastOrderValue: number;
  readonly paymentRefresh: PaymentRefreshControl;
  readonly previousBookings: PreviousBooking[];
  readonly reservations: readonly CustomerReservation[];
  readonly surface: SurfaceViewer;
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
  canCheckin: boolean,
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
  const count = `${checkedIn}/${totalQuantity}`;
  return {
    detail,
    label: t("attendee_form.checked_in"),
    value: canCheckin ? (
      <CheckinTriggerButton attendeeId={attendeeId} className="link-button">
        {count}
      </CheckinTriggerButton>
    ) : (
      count
    ),
  };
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

const SidebarDetails = ({
  action,
  rows,
  stats,
  title,
}: {
  action: Child;
  rows: readonly SummaryRow[];
  stats?: readonly StatItem[];
  title: string;
}): JSX.Element => (
  <Panel title={title}>
    <KeyValueList items={summaryItems(rows)} />
    {stats && <StatStrip items={stats} />}
    <div class="record-sheet-actions">{action}</div>
  </Panel>
);

export const AttendeeOverviewRecordSheet = ({
  activity,
  atBooking,
  attendee,
  bookings,
  contactRecords,
  lineAnswers,
  paymentRefresh,
  previousBookings,
  pastOrderCount,
  pastOrderValue,
  customerRows,
  orderRows,
  reservations,
  surface,
}: AttendeeOverviewProps): JSX.Element => {
  const isOwner = isOwnerRole(surface.adminLevel);
  const canCheckin = adminDestinationAllowed(
    "listingAttendeeCheckin",
    surface.adminLevel,
    surface.mode,
    "POST",
  );
  return (
    <RecordSheet
      className="attendee-record"
      document={
        <>
          <AttendeeBookingsTable bookings={bookings} />
          <CustomerReservations rows={reservations} />
          {AttendeeLineAnswersTable(lineAnswers)}
          {AttendeeAnswersTable(atBooking)}
          <PaymentDetails
            attendee={attendee}
            refresh={paymentRefresh}
            showBalanceLink={isOwner}
          />
          <ContactHistory attendee={attendee} contactRecords={contactRecords} />
          <AttendeeOrderHistoryTable
            rows={previousBookings}
            total={pastOrderCount}
          />
          <RecordActivityPanel
            allHref={`/admin/attendees/${attendee.id}/activity`}
            compactDates
            entries={activity}
            title={t("attendee_detail.recent_activity")}
          />
        </>
      }
      sidebar={
        <>
          <SidebarDetails
            action={
              canCheckin && (
                <AttendeeCheckins
                  attendeeId={attendee.id}
                  bookings={bookings}
                />
              )
            }
            rows={orderRows}
            stats={[
              checkedInStat(attendee.id, bookings, canCheckin),
              paymentStat(attendee, isOwner),
            ]}
            title={t("attendee_detail.this_order")}
          />
          <SidebarDetails
            action={<SendEmailAction attendee={attendee} isOwner={isOwner} />}
            rows={customerRows}
            title={t("attendee_form.details_heading")}
          />
          <Panel title={t("attendee_detail.past_orders")}>
            <StatStrip
              items={[
                { label: t("terms.bookings"), value: pastOrderCount },
                {
                  label: t("attendee_detail.total_spend"),
                  value: formatCurrency(pastOrderValue),
                },
              ]}
            />
          </Panel>
        </>
      }
    />
  );
};
