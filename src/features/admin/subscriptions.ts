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
  getSubscribedRows,
  type SubscribedRow,
} from "#db/subscriptions.ts";
import { map, requiredMapValue, unique } from "#fp";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { createIdEntityHandler } from "#routes/entity.ts";
import { adminRedirect, errorRedirect } from "#routes/response.ts";
import { authPageAt, formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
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
import { isOwnerRole } from "#types";

const idsOf = (
  rows: SubscribedRow[],
  pick: (row: SubscribedRow) => number,
): number[] => unique(map(pick)(rows));

/** Pair each row with its subscriber and ticket names. A failed checkout can
 * retain a zero-quantity row after the ticket was removed. */
const subscriberRows = async (rows: SubscribedRow[], loadPayments: boolean) => {
  if (rows.length === 0) return { payments: null, subscribers: [] };
  const attendeeIds = idsOf(rows, (row) => row.attendeeId);
  const { names, tickets, payments } = await readPage({
    names: attendeeNamesPart(attendeeIds, await requireRequestPrivateKey()),
    payments: loadPayments
      ? paymentSummariesPart(attendeeIds)
      : knownPart(null),
    tickets: namesByIdsPart(
      tables.listings,
      idsOf(rows, (row) => row.listingId),
    ),
  });
  const subscribers: SubscriberRow[] = rows.map((row) => ({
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
  }));
  return { payments, subscribers };
};

const handleSubscriptionsGet = authPageAt("subscriptions")(
  async (session, _request, flash) => {
    const surface = adminSurfaceContext(session.adminLevel);
    const { payments, subscribers } = await subscriberRows(
      await getSubscribedRows(),
      isOwnerRole(session.adminLevel),
    );
    return adminSubscriptionsPage({
      flash,
      payments,
      session,
      subscribers,
      surface,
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
