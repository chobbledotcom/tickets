/**
 * A sealed order once its session is settled: booked, or ended with a final
 * handled outcome.
 *
 * The order holds the buyer's personal details, so the settle step replaces
 * it with a receipt. `receiptRecord` keeps only the fields that a replay or
 * the buyer's return page reads. The prune deletes the receipt later. After
 * that, the session's standing answers for it (see session-standing.ts).
 */

import {
  changeCheckoutBundle,
  rewriteCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { dropStagedCheckoutAnswers } from "#db/checkout-pending-answers.ts";
import { readsAsBooking } from "#features/api/payment-processing/metadata.ts";
import type { ValidatedSession } from "#features/api/webhook-types.ts";
import type { SessionRejection } from "#payment/validated-session.ts";
import { buildMetadata } from "#shared/payment-helpers.ts";
import { parsePriceProof, withPriceProof } from "#shared/payment-signature.ts";
import { requireValue } from "#shared/required-value.ts";
import { isReceiptRecord, receiptRecord } from "#shared/session-metadata.ts";

/** Replace a settled session's order with its receipt: the sealed bundle of a
 * Stripe or Square checkout, or the sealed row of a SumUp checkout. A checkout
 * that carries its order in its own provider fields has nothing to replace.
 * The bundle write needs no guard: a receipt is the last state of the row,
 * and a second write puts back the same fields. The SumUp write replaces only
 * the row that it read, as every write to that row does. A session with text
 * can come from the earlier release, which staged that text in its own
 * row, so settlement takes that row back too. */
export const keepOrderReceipt = async ({
  intent,
  session,
  verdict,
}: ValidatedSession): Promise<void> => {
  if (intent.textAnswers !== undefined) {
    await dropStagedCheckoutAnswers(session);
  }
  const token = session.metadata.bundle;
  if (token === "" && session.replaceOrder === undefined) return;
  const receipt = receiptRecord(buildMetadata(intent));
  if (session.replaceOrder !== undefined) {
    await session.replaceOrder(
      withPriceProof(
        { ...receipt, listing: String(intent.items[0].e) },
        verdict.agreed,
      ),
    );
    return;
  }
  await rewriteCheckoutBundle(token, receipt);
};

/** The receipt of a rejected order, or null when the order is a receipt
 * already. The receipt keeps the booking lines only when the order reads as a
 * booking. Thus a replay reads the same lines as the first delivery. */
const rejectedReceiptOrNull = (
  order: Readonly<Record<string, string>>,
): Record<string, string> | null => {
  if (isReceiptRecord(order)) return null;
  const receipt = receiptRecord(order);
  if (readsAsBooking(order)) return receipt;
  const { items: _unread, ...withoutLines } = receipt;
  return withoutLines;
};

/** A rejected charge cannot book after a refund, so its order gives way to a
 * receipt. A replay of the refund reads only the booking lines. Unlike the
 * bundle write of a booked session, this write replaces only the order that
 * it read. */
export const keepRejectedOrderReceipt = async ({
  metadata,
  replaceOrder,
}: SessionRejection): Promise<void> => {
  if (metadata.bundle !== "") {
    await changeCheckoutBundle(metadata.bundle, rejectedReceiptOrNull);
    return;
  }
  if (replaceOrder === undefined) return;
  const receipt = rejectedReceiptOrNull(metadata);
  if (receipt === null) return;
  const proof = requireValue(
    parsePriceProof(metadata.price_proof),
    "A refunded checkout must have a price proof",
  );
  await replaceOrder(withPriceProof(receipt, proof.total));
};
