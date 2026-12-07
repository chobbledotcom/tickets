/**
 * Attendee Overview record sheet: a pinned detail rail beside one reading
 * column. The rail carries the identity and reference facts the shipped
 * Overview shows; the document carries its booking, answers, payment, contact
 * history, previous bookings, and activity. No field is new to this page.
 */

import type { ActivityLogEntry } from "#db/activity-log.ts";
import type { BookedAnswer } from "#db/question-types.ts";
import { sumOf } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AttendeeBooking } from "#routes/admin/attendee-form-dates.ts";
import type { LineAnswerRow } from "#routes/admin/attendee-line-answers.ts";
import { formatCurrency } from "#shared/currency.ts";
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
  readonly isOwner: boolean;
  readonly lineAnswers: readonly LineAnswerRow[];
  readonly paymentRefresh: PaymentRefreshControl;
  readonly previousBookings: PreviousBooking[];
  readonly summaryRows: readonly SummaryRow[];
}

/** The ticket count and checked-in progress the shipped Overview shows. */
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
  activityTabHref,
  atBooking,
  attendee,
  bookings,
  contactRecords,
  isOwner,
  lineAnswers,
  paymentRefresh,
  previousBookings,
  summaryRows,
}: AttendeeOverviewProps): JSX.Element => (
  <div class="attendee-record">
    <aside class="attendee-record-rail">
      <div class="attendee-record-identity">
        <h2>{attendee.name}</h2>
        {attendee.email && (
          <a class="muted small" href={`mailto:${attendee.email}`}>
            {attendee.email}
          </a>
        )}
      </div>
      <StatStrip
        items={[ticketsStat(bookings), paymentStat(attendee, isOwner)]}
      />
      <Panel title={t("attendee_form.details_heading")}>
        <KeyValueList
          items={summaryRows
            .filter(
              (row) =>
                row.labelKey !== "common.name" &&
                row.labelKey !== "common.email",
            )
            .map((row) => ({
              external: row.external,
              href: row.href,
              label: t(row.labelKey),
              value: row.value,
            }))}
        />
      </Panel>
    </aside>
    <div class="attendee-record-document">
      <AttendeeBookingsTable bookings={bookings} />
      {AttendeeAnswersTable(atBooking)}
      {AttendeeLineAnswersTable(lineAnswers)}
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
      <PreviousBookingsPanel bookings={previousBookings} />
      <Panel
        action={<a href={activityTabHref}>{t("entity.view_all_activity")}</a>}
        flush={activity.length > 0}
        title={t("attendee_detail.recent_activity")}
      >
        <ActivityLogTable entries={activity} />
      </Panel>
    </div>
  </div>
);
