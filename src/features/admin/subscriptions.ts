/** The Subscriptions page: who subscribed, to what, and where Stripe says each
 * subscription stands. Only an owner can cancel a subscription. */

import { paymentSummariesPart } from "#accounting/attendee-payments.ts";
import { logActivity } from "#db/activity-log.ts";
import { attendeeNamesPart } from "#db/attendees/queries.ts";
import { knownPart, readPage } from "#db/fill-together.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import {
  getSubscribedRowOrNull,
  type SubscribedRow,
  subscribedListingIds,
  subscribedRowsPart,
  subscriberIds,
} from "#db/subscriptions.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";
import { createIdEntityHandler } from "#features/entity.ts";
import { adminRedirect, errorRedirect } from "#features/response.ts";
import { authPageAt, formGuardAt } from "#features/route-gates.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { adminDestinationAllowed, adminPath } from "#shared/admin-surface.ts";
import { siteMode } from "#shared/read-only-mode.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  cancelOwnerSubscription,
  type OwnerCancel,
} from "#shared/subscriptions/cancellation.ts";
import {
  adminSubscriptionsPage,
  type SubscriberRow,
  type Subscribers,
} from "#templates/admin/subscriptions.tsx";

/** Pair each row with its subscriber and ticket names, and what the
 * subscriber paid. A failed checkout can retain a zero-quantity row after the
 * ticket was removed. */
const subscriberRows = async (showPayments: boolean): Promise<Subscribers> => {
  const { rows, names, tickets, payments } = await readPage({
    names: attendeeNamesPart(subscriberIds, requireRequestPrivateKey),
    payments: showPayments
      ? paymentSummariesPart(subscriberIds)
      : knownPart(null),
    rows: subscribedRowsPart(),
    tickets: namesByIdsPart(tables.listings, subscribedListingIds),
  });
  const subscriber = (row: SubscribedRow): SubscriberRow => ({
    attendeeId: row.attendeeId,
    bookingId: row.id,
    interval: row.recurringInterval,
    name: requiredMapValue(names, row.attendeeId),
    price: row.recurringPrice,
    status: row.subscriptionStatus,
    stripeId: row.subscriptionId,
    tax: row.recurringTax,
    ticket:
      row.quantity === 0 && !tickets.has(row.listingId)
        ? t("subscriptions.ticket_removed")
        : requiredMapValue(tickets, row.listingId),
  });
  if (payments === null)
    return { rows: rows.map(subscriber), withPayments: false };
  return {
    rows: rows.map((row) => ({
      ...subscriber(row),
      payments: requiredMapValue(payments, row.attendeeId),
    })),
    withPayments: true,
  };
};

const handleSubscriptionsGet = authPageAt("subscriptions")(
  async (session, _request, flash) =>
    adminSubscriptionsPage({
      flash,
      session,
      subscribers: await subscriberRows(
        adminDestinationAllowed(
          "ledgerAccount",
          session.adminLevel,
          siteMode(),
        ),
      ),
    }),
);

/** What the owner reads after each cancel result, and whether this request
 * stopped the subscription at Stripe. */
const CANCEL_ANSWERS: Record<
  OwnerCancel,
  { message: string; stopped: boolean }
> = {
  behind: { message: "subscriptions.success.cancelled_behind", stopped: true },
  cancelled: { message: "subscriptions.success.cancelled", stopped: true },
  ended: { message: "subscriptions.error.ended", stopped: false },
  not_cancelled: {
    message: "subscriptions.error.not_cancelled",
    stopped: false,
  },
};

const handleSubscriptionCancelPost = createIdEntityHandler(
  getSubscribedRowOrNull,
)(formGuardAt("/admin/subscriptions/:id/cancel"))(async (row) => {
  const answer = CANCEL_ANSWERS[await cancelOwnerSubscription(row)];
  if (!answer.stopped) {
    return errorRedirect(adminPath("subscriptions", {}), t(answer.message));
  }
  await logActivity(
    `Subscription ${row.subscriptionId} cancelled`,
    row.listingId,
    row.attendeeId,
  );
  return adminRedirect("subscriptions", {}, t(answer.message), true);
});

export const adminHandlers = defineAdminRoutes({
  "GET /admin/subscriptions": handleSubscriptionsGet,
  "POST /admin/subscriptions/:id/cancel": handleSubscriptionCancelPost,
});
