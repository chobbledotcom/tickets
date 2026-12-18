/** The Subscriptions page: who subscribed, to what, and where Stripe says each
 * subscription stands. Only an owner can cancel a subscription. */

import { paymentSummaries } from "#accounting/attendee-payments.ts";
import { logActivity } from "#db/activity-log.ts";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
import { listingNamesByIds } from "#db/listings/records.ts";
import {
  getSubscribedRowOrNull,
  getSubscribedRows,
  type SubscribedRow,
} from "#db/subscriptions.ts";
import { map, requiredMapValue, unique } from "#fp";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { createIdEntityHandler } from "#routes/entity.ts";
import { adminRedirect, errorRedirect } from "#routes/response.ts";
import { authPageAt, formGuardAt } from "#routes/route-gates.ts";
import { adminDestinationAllowed, adminPath } from "#shared/admin-surface.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import {
  cancelOwnerSubscription,
  type OwnerCancel,
} from "#shared/subscriptions/cancellation.ts";
import {
  adminSubscriptionsPage,
  type SubscriberRow,
} from "#templates/admin/subscriptions.tsx";

const idsOf = (
  rows: SubscribedRow[],
  pick: (row: SubscribedRow) => number,
): number[] => unique(map(pick)(rows));

/** Pair each row with its subscriber and ticket names, and what the
 * subscriber paid. A failed checkout can retain a zero-quantity row after the
 * ticket was removed. */
const subscriberRows = async (
  rows: SubscribedRow[],
  showPayments: boolean,
): Promise<SubscriberRow[]> => {
  const attendeeIds = idsOf(rows, (row) => row.attendeeId);
  const [names, tickets, payments] = await Promise.all([
    getAttendeeNamesByIds(attendeeIds, await requireRequestPrivateKey()),
    listingNamesByIds(idsOf(rows, (row) => row.listingId)),
    showPayments ? paymentSummaries(attendeeIds) : null,
  ]);
  return rows.map((row) => ({
    attendeeId: row.attendeeId,
    bookingId: row.id,
    interval: row.recurringInterval,
    name: requiredMapValue(names, row.attendeeId),
    payments: payments && requiredMapValue(payments, row.attendeeId),
    price: row.recurringPrice,
    status: row.subscriptionStatus,
    stripeId: row.subscriptionId,
    tax: row.recurringTax,
    ticket:
      row.quantity === 0 && !tickets.has(row.listingId)
        ? t("subscriptions.ticket_removed")
        : requiredMapValue(tickets, row.listingId),
  }));
};

const handleSubscriptionsGet = authPageAt("subscriptions")(
  async (session, _request, flash) => {
    const surface = adminSurfaceContext(session.adminLevel);
    const showPayments = adminDestinationAllowed("ledgerAccount", surface);
    return adminSubscriptionsPage({
      canCancel: adminDestinationAllowed("subscriptionCancel", surface),
      flash,
      session,
      showPayments,
      subscribers: await subscriberRows(
        await getSubscribedRows(),
        showPayments,
      ),
    });
  },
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
