import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { markSessionFailed, reserveSession } from "#db/processed-payments.ts";
import {
  type CallbackOutcome,
  settlePaymentCallback,
} from "#routes/api/payment-callback.ts";
import {
  buildSumupSession,
  resolveSumupCheckoutById,
} from "#shared/sumup/checkout-resolution.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { asSession } from "#test-utils/payment-session.ts";
import {
  ourRejection,
  withRefundAnswering,
  withSucceedingRefundFor,
} from "#test-utils/rejected-charge.ts";
import {
  stageSignedMultiItemSumupCheckout,
  stageSignedSumupCheckout,
  sumupCheckout,
  withSumupCheckoutStatus,
} from "#test-utils/sumup.ts";

/** A real session, built the way the SumUp adapter builds one. `signed: false`
 * leaves out the price proof, which is the only thing that proves a paid
 * session is ours. */
const sessionFor = (status: "FAILED" | "PAID" | "PENDING", signed: boolean) =>
  asSession(
    buildSumupSession(
      sumupCheckout({ reference: `cs_${status}_${signed}`, status }),
      {
        email: "alice@example.com",
        items: '[{"e":1,"q":1,"p":1000}]',
        name: "Alice",
        ...(signed ? { price_proof: "1000.not-a-real-signature" } : {}),
      },
    ),
  );

/** Settle a staged checkout the way the webhook does: resolve it from the
 * staged row (real signed metadata), then settle what came back. */
const settleStaged = async (
  checkoutId: string,
  reference: string,
): Promise<CallbackOutcome> => {
  const restore = withSumupCheckoutStatus(reference, "PAID", "txn_staged");
  try {
    const { resolved } = await resolveSumupCheckoutById(checkoutId, "Webhook");
    return await settlePaymentCallback(resolved);
  } finally {
    restore.restore();
  }
};

describeWithEnv("settlePaymentCallback", { db: true }, () => {
  test("asks to be tried again when the provider's answer was unusable", async () => {
    expect(await settlePaymentCallback("retry")).toEqual({ kind: "refused" });
  });

  test("says nothing has happened when the provider says not yet", async () => {
    expect(await settlePaymentCallback("skip")).toEqual({ kind: "not_yet" });
  });

  test("says it does not know the session when there is none", async () => {
    expect(await settlePaymentCallback(null)).toEqual({
      kind: "unrecognised",
    });
  });

  test("records an unpaid session rather than passing over it", async () => {
    // Kept apart from "not yet": the provider gave us a session and it is not
    // paid, which is worth a line in the log where a plain "not yet" is not.
    const session = sessionFor("PENDING", true);

    expect(await settlePaymentCallback(session)).toEqual({
      kind: "unpaid",
      session,
    });
  });

  test("names a declined or expired checkout apart from an unpaid one", async () => {
    // A browser that lands on a failed checkout gets the cancel page, so the
    // answer says it can never be paid rather than "not yet".
    const session = sessionFor("FAILED", true);

    expect(await settlePaymentCallback(session)).toEqual({
      kind: "failed",
      session,
    });
  });

  test("will not touch money for a paid session nothing proves is ours", async () => {
    // No valid price proof: refunding could refund another site's payment.
    const session = sessionFor("PAID", false);

    expect(await settlePaymentCallback(session)).toEqual({
      kind: "unverifiable",
      session,
    });
  });

  test("says another request holds the reservation right now", async () => {
    // Reserved but not finalized — the two-phase lock's mid-flight window.
    // Nobody has decided anything, so the answer asks the provider again
    // rather than reporting money moved.
    const { reference } = await stageSignedSumupCheckout("co_held");
    await reserveSession(reference);

    const outcome = await settleStaged("co_held", reference);

    expect(outcome).toMatchObject({
      kind: "held",
      result: {
        error: "Payment is being processed. Please wait a moment and refresh.",
        status: 409,
        success: false,
      },
    });
  });

  test("blames the booking's first listing when it cannot be read", async () => {
    // A multi-item booking's failure is attributed for the log, and the
    // booking belongs to its first listing — not whichever item a reader
    // last happened to look at.
    const { listings, reference } = await stageSignedMultiItemSumupCheckout(
      "co_first_item",
      2,
    );
    await reserveSession(reference);

    const outcome = await settleStaged("co_first_item", reference);

    expect(outcome).toMatchObject({
      kind: "held",
      listingId: listings[0]!.id,
    });
  });

  for (const [name, stored] of [
    [
      "a refund stored with a 409",
      { error: "The price changed.", refunded: true, status: 409 },
    ],
    [
      "an outcome stored with a 200 that names no refund",
      { error: "This payment has already been processed.", status: 200 },
    ],
  ] as const) {
    test(`answers ${name} as settled, not as held`, async () => {
      const { reference } = await stageSignedSumupCheckout(
        `co_${stored.status}`,
      );
      await reserveSession(reference);
      await markSessionFailed(reference, stored);

      const outcome = await settleStaged(`co_${stored.status}`, reference);

      expect(outcome).toMatchObject({
        kind: "settled",
        result: { error: stored.error },
      });
    });
  }

  test("answers a rejected charge whose refund went through as settled", async () => {
    const { result } = await withSucceedingRefundFor(500)(() =>
      settlePaymentCallback(ourRejection("pi_callback_settled")),
    );

    expect(result).toMatchObject({
      kind: "rejected",
      receipt: { refunded: true, settled: true },
    });
  });

  test("answers a rejected charge whose refund was turned down as unsettled", async () => {
    const { result } = await withRefundAnswering(() => ({
      kind: "rejected",
      reason: "failed",
    }))(() => settlePaymentCallback(ourRejection("pi_callback_unsettled")));

    expect(result).toMatchObject({
      kind: "rejected_unsettled",
      receipt: { refunded: false, settled: false },
    });
  });
});
