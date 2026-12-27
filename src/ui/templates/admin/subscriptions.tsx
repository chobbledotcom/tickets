// effects: pure
/** The Subscriptions page: every booking that started a Stripe subscription. */

import { ATTENDEE } from "#accounting/accounts.ts";
import type { PaymentSummary } from "#accounting/attendee-payments.ts";
import type { AuthSession } from "#features/auth.ts";
import { t } from "#i18n";
import { isCancellable } from "#payment/subscription-machine-spec.ts";
import {
  adminDestinationAllowed,
  adminPath,
  adminRecordPath,
} from "#shared/admin-surface.ts";
import { formatCurrency } from "#shared/currency.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import { siteMode } from "#shared/read-only-mode.ts";
import {
  RECURRING_CHARGE_KEYS,
  SUBSCRIPTION_STATUS_LABEL_KEYS,
} from "#shared/subscriptions/labels.ts";
import type {
  RecurringInterval,
  SubscriptionStatus,
} from "#shared/subscriptions/plan.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { InlineFormButton } from "#templates/components/inline-form-button.tsx";
import { linkCell } from "#templates/components/link-cell.tsx";
import {
  labelColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

/** One subscriber, with the names already decrypted. */
export type SubscriberRow = {
  attendeeId: number;
  bookingId: number;
  interval: RecurringInterval;
  name: string;
  price: number;
  status: SubscriptionStatus;
  stripeId: string;
  tax: number;
  ticket: string;
};

type SubscriberWithPayments = SubscriberRow & { payments: PaymentSummary };
export type Subscribers =
  | { withPayments: true; rows: SubscriberWithPayments[] }
  | { withPayments: false; rows: SubscriberRow[] };

const subscriberTable = defineTable<SubscriberRow>([
  translatedTableColumn(
    "subscriptions.column.subscriber",
    linkCell(
      (row) => adminPath("attendee", { attendeeId: row.attendeeId }),
      (row) => row.name,
    ),
  ),
  translatedTableColumn("subscriptions.column.ticket", (row) => row.ticket),
  translatedTableColumn("subscriptions.column.charge", (row) =>
    t(RECURRING_CHARGE_KEYS[row.interval], {
      amount: formatCurrency(row.price),
    }),
  ),
  translatedTableColumn("subscriptions.column.tax", (row) =>
    formatCurrency(row.tax),
  ),
  labelColumn(
    "subscriptions.column.status",
    SUBSCRIPTION_STATUS_LABEL_KEYS,
    (row) => row.status,
  ),
  translatedTableColumn(
    "subscriptions.column.stripe_id",
    (row) => row.stripeId,
  ),
]);

/** What each subscriber paid. Only an owner sees money from the ledger, so the
 * count links to the subscriber's ledger statement. */
const paymentTable = defineTable<SubscriberWithPayments>([
  translatedTableColumn(
    "subscriptions.column.payments",
    linkCell(
      (row) =>
        adminPath("ledgerAccount", {
          ref: String(row.attendeeId),
          type: ATTENDEE,
        }),
      (row) => String(row.payments.count),
    ),
  ),
  translatedTableColumn("subscriptions.column.total_paid", (row) =>
    formatCurrency(row.payments.total),
  ),
  translatedTableColumn(
    "subscriptions.column.last_payment",
    ({ payments: { lastPaidAt } }) =>
      lastPaidAt === null
        ? t("subscriptions.no_payment")
        : formatDatetimeShort(lastPaidAt),
  ),
]);

/** A subscription that ended has nothing left to cancel. */
const cancelTable = defineTable<SubscriberRow>([
  translatedTableColumn("subscriptions.column.cancel", (row) =>
    isCancellable(row.status) ? (
      <InlineFormButton
        action={adminRecordPath("subscriptionCancel", row.bookingId)}
      >
        {t("subscriptions.cancel.button")}
      </InlineFormButton>
    ) : (
      ""
    ),
  ),
]);

const renderSubscribers = <Row extends SubscriberRow>(
  session: AuthSession,
  flash: FlashFields,
  subscribers: Row[],
  paymentColumns: readonly TableColumn<Row>[],
): string => {
  const canCancel = adminDestinationAllowed(
    "subscriptionCancel",
    session.adminLevel,
    siteMode(),
    "POST",
  );
  const columns = [
    ...subscriberTable.columns,
    ...paymentColumns,
    ...(canCancel ? cancelTable.columns : []),
  ];
  return renderAdminPageSpec<Row>({
    flash,
    list: {
      columns,
      empty: t("subscriptions.empty"),
      intro: (
        <>
          <p class="prose">{t("subscriptions.intro")}</p>
          {canCancel ? (
            <p class="prose">{t("subscriptions.cancel.warning")}</p>
          ) : (
            ""
          )}
        </>
      ),
      items: subscribers,
    },
    route: "subscriptions",
    session,
    title: t("subscriptions.title"),
  });
};

export const adminSubscriptionsPage = ({
  flash,
  session,
  subscribers,
}: {
  flash: FlashFields;
  session: AuthSession;
  subscribers: Subscribers;
}): string =>
  subscribers.withPayments
    ? renderSubscribers(session, flash, subscribers.rows, paymentTable.columns)
    : renderSubscribers(session, flash, subscribers.rows, []);
