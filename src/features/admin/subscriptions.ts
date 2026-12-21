/** The Subscriptions page: who subscribed, to what, and where Stripe says each
 * subscription stands. Only an owner can cancel a subscription. */

import { paymentSummariesPart } from "#accounting/attendee-payments.ts";
import { logActivity } from "#db/activity-log.ts";
import { attendeeNamesPart } from "#db/attendees/queries.ts";
import { readPage } from "#db/fill-together.ts";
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
import { adminRedirect } from "#routes/response.ts";
import { authPageAt, formGuardAt } from "#routes/route-gates.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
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
): Promise<SubscriberRow[]> => {
  if (rows.length === 0) return [];
  const attendeeIds = idsOf(rows, (row) => row.attendeeId);
  const { names, tickets, payments } = await readPage({
    names: attendeeNamesPart(attendeeIds, await requireRequestPrivateKey()),
    payments: paymentSummariesPart(attendeeIds),
    tickets: namesByIdsPart(
      tables.listings,
      idsOf(rows, (row) => row.listingId),
    ),
  });
  return rows.map((row) => ({
    attendeeId: row.attendeeId,
    bookingId: row.id,
    interval: row.recurringInterval,
    name: requiredMapValue(names, row.attendeeId),
    payments: requiredMapValue(payments, row.attendeeId),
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
  async (session, _request, flash) =>
    adminSubscriptionsPage({
      flash,
      session,
      subscribers: await subscriberRows(await getSubscribedRows()),
    }),
);

const CANCEL_MESSAGES: Record<OwnerCancel["outcome"], string> = {
  behind: "subscriptions.success.cancelled_behind",
  cancelled: "subscriptions.success.cancelled",
  ended: "subscriptions.error.ended",
  not_cancelled: "subscriptions.error.not_cancelled",
};

const CANCEL_FAILURE_STATUS: Record<
  Extract<OwnerCancel, { outcome: "not_cancelled" }>["reason"],
  number
> = {
  network_error: 502,
  not_configured: 503,
  provider_error: 502,
  rate_limited: 429,
  refused: 502,
  timeout: 504,
};

const handleSubscriptionCancelPost = createIdEntityHandler(
  getSubscribedRowOrNull,
)(formGuardAt("/admin/subscriptions/:id/cancel"))(async (row) => {
  const answer = await cancelOwnerSubscription(row);
  const message = t(CANCEL_MESSAGES[answer.outcome]);
  if (answer.outcome === "ended" || answer.outcome === "not_cancelled") {
    const status =
      answer.outcome === "not_cancelled"
        ? CANCEL_FAILURE_STATUS[answer.reason]
        : 409;
    return adminRedirect("subscriptions", {}, message, false, { status });
  }
  await logActivity(
    `Subscription ${row.subscriptionId} cancelled`,
    row.listingId,
    row.attendeeId,
  );
  return adminRedirect("subscriptions", {}, message, true);
});

export const adminHandlers = defineAdminRoutes({
  "GET /admin/subscriptions": handleSubscriptionsGet,
  "POST /admin/subscriptions/:id/cancel": handleSubscriptionCancelPost,
});
