/**
 * Attendee Overview dashboard: compact stat strip plus two-column layout.
 * Main column holds bookings, answers, previous bookings, and recent activity.
 * Sidebar holds attendee details, payment, and contact history.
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
import { formatDatetimeShort } from "#shared/dates.ts";
import { INVOICE_STATUS_LABEL_KEYS } from "#shared/invoices/status.ts";
import { ActivityLogTable } from "#templates/admin/activity-log.tsx";
import {
  AttendeeAnswersTable,
  AttendeeBookingsTable,
  AttendeeLineAnswersTable,
} from "#templates/admin/attendee-detail.tsx";
import {
  ContactHistory,
  type ContactRecordsByChannel,
  type PreviousBooking,
  PreviousBookingsPanel,
} from "#templates/admin/attendee-page.tsx";
import {
  PaymentDetails,
  type PaymentRefreshControl,
  refundedOr,
} from "#templates/admin/attendees.tsx";
import type { SummaryRow } from "#templates/admin/entity-pages.tsx";
import {
  DashboardGrid,
  KeyValueList,
  Panel,
  type StatItem,
  StatStrip,
} from "#templates/components/dashboard.tsx";
import type { Attendee } from "#types";

export interface AttendeeOverviewProps {
  readonly activity: ActivityLogEntry[];
  readonly activityTabHref: string;
  readonly atBooking: readonly BookedAnswer[];
  readonly attendee: Attendee;
  readonly bookings: AttendeeBooking[];
  readonly contactRecords: ContactRecordsByChannel;
  readonly invoices: readonly InvoiceSummary[];
  readonly isOwner: boolean;
  readonly lineAnswers: readonly LineAnswerRow[];
  readonly paymentRefresh: PaymentRefreshControl;
  readonly previousBookings: PreviousBooking[];
  readonly summaryRows: readonly SummaryRow[];
}

/** Build the Tickets metric cell from the attendee's real booking lines. */
const ticketsStat = (bookings: readonly AttendeeBooking[]): StatItem => {
  const totalQuantity = sumOf((b: AttendeeBooking) => b.quantity)(bookings);
  if (totalQuantity === 0) {
    return {
      label: t("common.quantity"),
      value: <span class="muted">{t("admin.attendee_table.no_quantity")}</span>,
    };
  }
  const checkedIn = sumOf((b: AttendeeBooking) => b.checkedIn)(bookings);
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
    label: t("common.quantity"),
    value: String(totalQuantity),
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

/** Build the Payment metric cell (amount paid, refund badge, or balance due). */
const paymentStat = (attendee: Attendee, isOwner: boolean): StatItem => {
  const paid = Number.parseInt(attendee.price_paid, 10);
  const owed = attendee.remaining_balance;
  const value =
    paid > 0
      ? formatCurrency(attendee.price_paid)
      : owed > 0
        ? formatCurrency(owed)
        : t("attendee_detail.payment_free");
  const detail = refundedOr(
    attendee.refunded,
    owed > 0
      ? balanceDueDetail(
          attendee.id,
          t("attendee_detail.balance_due", { amount: formatCurrency(owed) }),
          isOwner,
        )
      : undefined,
  );
  return {
    detail,
    label: t("attendee_detail.payment_stat_label"),
    value,
  };
};

/** Build the Registered metric cell, pairing it with the newest invoice when one exists. */
const registeredStat = (
  attendee: Attendee,
  invoices: readonly InvoiceSummary[],
): StatItem => {
  const [newestInvoice] = invoices;
  const detail = newestInvoice ? (
    <a href={adminPath("invoice", { id: newestInvoice.id })}>
      {newestInvoice.id} — {t(INVOICE_STATUS_LABEL_KEYS[newestInvoice.status])}
    </a>
  ) : undefined;
  return {
    detail,
    label: t("common.registered"),
    value: formatDatetimeShort(attendee.created),
  };
};

/** Pick the latest ISO outreach timestamp across email and phone channels. */
const latestContactTimestamp = (
  contactRecords: ContactRecordsByChannel,
): string => {
  const emailLast = contactRecords.email?.record.lastContact ?? "";
  const phoneLast = contactRecords.phone?.record.lastContact ?? "";
  return emailLast >= phoneLast ? emailLast : phoneLast;
};

/** Build the Previous bookings metric cell with the latest contact date if any. */
const historyStat = (
  previousBookings: readonly PreviousBooking[],
  contactRecords: ContactRecordsByChannel,
): StatItem => {
  const lastContact = latestContactTimestamp(contactRecords);
  return {
    detail: lastContact
      ? `${t("attendee_form.last_contacted")}: ${formatDatetimeShort(lastContact)}`
      : undefined,
    label: t("attendee_detail.previous_bookings"),
    value: String(previousBookings.length),
  };
};

/** The Attendee Overview dashboard tab body. */
export const AttendeeOverviewDashboard = ({
  activity,
  activityTabHref,
  atBooking,
  attendee,
  bookings,
  contactRecords,
  invoices,
  isOwner,
  lineAnswers,
  paymentRefresh,
  previousBookings,
  summaryRows,
}: AttendeeOverviewProps): JSX.Element => (
  <div class="attendee-dashboard">
    <StatStrip
      items={[
        ticketsStat(bookings),
        paymentStat(attendee, isOwner),
        registeredStat(attendee, invoices),
        historyStat(previousBookings, contactRecords),
      ]}
    />
    <DashboardGrid
      layout="asymmetric"
      main={
        <>
          <AttendeeBookingsTable bookings={bookings} />
          {AttendeeAnswersTable(atBooking)}
          {AttendeeLineAnswersTable(lineAnswers)}
          <PreviousBookingsPanel bookings={previousBookings} />
          <Panel
            action={
              <a href={activityTabHref}>{t("entity.view_all_activity")}</a>
            }
            flush={activity.length > 0}
            title={t("attendee_detail.recent_activity")}
          >
            <ActivityLogTable entries={activity} />
          </Panel>
        </>
      }
      side={
        <>
          <Panel title={t("attendee_form.details_heading")}>
            <KeyValueList
              items={summaryRows.map((row) => ({
                external: row.external,
                href: row.href,
                label: t(row.labelKey),
                value: row.value,
              }))}
            />
          </Panel>
          <PaymentDetails
            attendee={attendee}
            refresh={paymentRefresh}
            showBalanceLink={isOwner}
          />
          <ContactHistory
            attendee={attendee}
            contactRecords={contactRecords}
            isOwner={isOwner}
            previousBookings={previousBookings}
          />
        </>
      }
    />
  </div>
);
