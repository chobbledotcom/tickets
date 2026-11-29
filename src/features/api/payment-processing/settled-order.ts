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
  redactBundleAnswers,
  rewriteCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { dropStagedCheckoutAnswers } from "#db/checkout-pending-answers.ts";
import type { SessionRejection } from "#payment/validated-session.ts";
import type { ValidatedSession } from "#routes/api/webhook-types.ts";
import { buildMetadata } from "#shared/payment-helpers.ts";
import { parsePriceProof, withPriceProof } from "#shared/payment-signature.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  receiptRecord,
  withoutCheckoutText,
} from "#shared/session-metadata.ts";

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
        { ...receipt, listing: String(intent.items[0]!.e) },
        verdict.agreed,
      ),
    );
    return;
  }
  await rewriteCheckoutBundle(token, receipt);
};

/** A rejected charge cannot book after a refund. Refund replay still reads
 * the order, but it does not need the text for an email. Unlike the bundle
 * receipt write, this write replaces only the order that it read. Thus it
 * never puts the text back over a receipt that another delivery stored. */
export const redactRejectedOrderAnswers = async ({
  metadata,
  replaceOrder,
}: SessionRejection): Promise<void> => {
  if (metadata.bundle !== "") {
    await redactBundleAnswers(metadata.bundle);
    return;
  }
  if (replaceOrder === undefined) return;
  const record = withoutCheckoutText(metadata);
  if (record === null) return;
  const proof = requireValue(
    parsePriceProof(metadata.price_proof),
    "A refunded checkout must have a price proof",
  );
  await replaceOrder(withPriceProof(record, proof.total));
};
