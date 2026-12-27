/**
 * A paid checkout of ours whose stored order is gone or will not open.
 *
 * The buyer paid and the site cannot book them. The callback stays retryable,
 * because a lost row can come back from a restore. The site sends no refund:
 * only an admin decides what happens to the money. The admin is told in three
 * places: the error log, the listing's notes, and the activity log. The note
 * and the activity line land once per payment, however often the provider
 * retries. A subscription keeps charging until somebody cancels it, so its
 * note names the subscription.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { logActivity } from "#db/activity-log.ts";
import { withTransaction } from "#db/client.ts";
import { createSystemNote } from "#db/notes/queries.ts";
import { noteTargets } from "#db/notes/target.ts";
import { paymentReferenceIndex } from "#db/payment-reference-store.ts";
import { loadRefundAuthorityByReference } from "#db/provider-refund-authority.ts";
import { requireSignedListingId } from "#features/api/payment-processing/metadata.ts";
import { t } from "#i18n";
import type { RefundAuthorityStateName } from "#payment/refund-authority-state.ts";
import { paidPaymentReferenceOf } from "#payment/validated-session.ts";
import { formatCurrency } from "#shared/currency.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { PAYMENT_PROVIDERS } from "#shared/payment-providers.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";

/** Why the order cannot be opened, in the words an admin reads. */
const REASON_TEXT = {
  order_missing: () => t("payment.lost_order.order_missing"),
  order_unreadable: () => t("payment.lost_order.order_unreadable"),
} as const;

export type LostOrderReason = keyof typeof REASON_TEXT;

const refundAsked = () => t("payment.lost_order.refund_asked");

/** What the refund record of the payment says, in the words an admin reads.
 * An earlier refusal of the same payment can already hold a refund. Only a
 * ready record has no refund on its way. The record is never pruned, so it
 * still answers when the payment row is gone. */
const REFUND_TEXT = {
  completed: () => t("payment.lost_order.refund_returned"),
  needs_owner_choice: refundAsked,
  needs_provider_check: refundAsked,
  observing: refundAsked,
  ready: () => t("payment.lost_order.refund_none"),
  send_armed: refundAsked,
} as const satisfies Record<RefundAuthorityStateName, () => string>;

/** The refund words for the payment. Every refund goes through the refund
 * record, so a payment with no record had no refund. */
const refundTextFor = async (
  session: ValidatedPaymentSession,
): Promise<string> => {
  const authority = await loadRefundAuthorityByReference(
    await paymentReferenceIndex(paidPaymentReferenceOf(session)),
  );
  return REFUND_TEXT[authority === null ? "ready" : authority.state.kind]();
};

/** The subscription that the checkout started, for the error log. */
const subscriptionDetail = (session: ValidatedPaymentSession): string =>
  session.subscription === undefined
    ? ""
    : `, subscription=${session.subscription.id}`;

/** The note on the listing. A checkout that started a subscription says so,
 * because a refund of the payment does not end the subscription. */
const noteFor = (
  session: ValidatedPaymentSession,
  facts: Record<string, string>,
): string =>
  session.subscription === undefined
    ? t("payment.lost_order.note", facts)
    : t("payment.lost_order.note_subscription", {
        ...facts,
        subscription: session.subscription.id,
      });

/** Tell the admin about a paid checkout that cannot be booked. */
export const reportLostOrder = async (
  session: ValidatedPaymentSession,
  reason: LostOrderReason,
): Promise<void> => {
  const listingId = requireSignedListingId(session);
  logError({
    code: ErrorCode.PAYMENT_SESSION,
    detail: `Paid checkout has no usable order: ${reason} (session=${session.id}, provider=${session.provider}, payment=${session.paymentReference}, amount=${session.amountTotal} ${session.currency}${subscriptionDetail(session)})`,
    listingId,
  });
  const facts = {
    amount: formatCurrency(session.amountTotal),
    provider: PAYMENT_PROVIDERS[session.provider].label,
    reason: REASON_TEXT[reason](),
    reference: session.paymentReference,
    refund: await refundTextFor(session),
  };
  await withTransaction(async (tx) => {
    const written = await createSystemNote(
      noteTargets.of("listing")(listingId),
      noteFor(session, facts),
      { key: await hmacHash(session.id), purpose: "checkout_order_lost" },
      tx,
    );
    if (written) {
      await logActivity(
        t("payment.lost_order.activity", facts),
        listingId,
        null,
        tx,
      );
    }
  });
};
