// effects: pure
/** The Subscriptions page: every booking that started a Stripe subscription. */

import { ATTENDEE } from "#accounting/accounts.ts";
import type { PaymentSummary } from "#accounting/attendee-payments.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { isCancellable } from "#payment/subscription-machine-spec.ts";
import type { AuthSession } from "#routes/auth.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import {
  adminDestinationAllowed,
  adminPath,
  adminRecordPath,
} from "#shared/admin-surface.ts";
import { formatCurrency } from "#shared/currency.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import {
  RECURRING_CHARGE_KEYS,
  SUBSCRIPTION_STATUS_LABEL_KEYS,
} from "#shared/subscriptions/labels.ts";
import type {
  RecurringInterval,
  SubscriptionStatus,
} from "#shared/subscriptions/plan.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { InlineFormButton } from "#templates/components/inline-form-button.tsx";
import { linkCell } from "#templates/components/link-cell.tsx";
import { SurfaceLink } from "#templates/components/surface-link.tsx";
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

const subscriberColumns: readonly TableColumn<SubscriberRow>[] = [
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
];

/** What each subscriber paid. Only owners see money columns, and the count
 * links to the subscriber's ledger statement only while Money is on. */
const paymentColumns = (
  payments: ReadonlyMap<number, PaymentSummary>,
  surface: AdminSurfaceContext,
): readonly TableColumn<SubscriberRow>[] => [
  translatedTableColumn("subscriptions.column.payments", (row) => (
    <SurfaceLink
      params={{ ref: String(row.attendeeId), type: ATTENDEE }}
      route="ledgerAccount"
      surface={surface}
    >
      {String(requiredMapValue(payments, row.attendeeId).count)}
    </SurfaceLink>
  )),
  translatedTableColumn("subscriptions.column.total_paid", (row) =>
    formatCurrency(requiredMapValue(payments, row.attendeeId).total),
  ),
  translatedTableColumn("subscriptions.column.last_payment", (row) => {
    const { lastPaidAt } = requiredMapValue(payments, row.attendeeId);
    return lastPaidAt === null
      ? t("subscriptions.no_payment")
      : formatDatetimeShort(lastPaidAt);
  }),
];

/** A subscription that ended has nothing left to cancel. */
const cancelColumn: TableColumn<SubscriberRow> = translatedTableColumn(
  "subscriptions.column.cancel",
  (row) =>
    isCancellable(row.status) ? (
      <InlineFormButton
        action={adminRecordPath("subscriptionCancel", row.bookingId)}
      >
        {t("subscriptions.cancel.button")}
      </InlineFormButton>
    ) : (
      ""
    ),
);

export const adminSubscriptionsPage = ({
  flash,
  payments,
  session,
  subscribers,
  surface,
}: {
  flash: FlashFields;
  payments: ReadonlyMap<number, PaymentSummary> | null;
  session: AuthSession;
  subscribers: SubscriberRow[];
  surface: AdminSurfaceContext;
}): string => {
  const canCancel = adminDestinationAllowed("subscriptionCancel", surface);
  const columns: TableColumn<SubscriberRow>[] = [
    ...subscriberColumns,
    ...(payments !== null ? paymentColumns(payments, surface) : []),
    ...(canCancel ? [cancelColumn] : []),
  ];
  return renderAdminPageSpec({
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
    surface,
    title: t("subscriptions.title"),
  });
};
