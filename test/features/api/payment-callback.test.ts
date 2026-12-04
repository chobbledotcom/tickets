import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { markSessionFailed, reserveSession } from "#db/processed-payments.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import {
  type CallbackOutcome,
  settlePaymentCallback,
} from "#routes/api/payment-callback.ts";
import { resolveSumupCheckoutById } from "#shared/sumup/checkout-resolution.ts";
import { releasedTextMeta } from "#test-utils/checkout-text.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { freeTextQuestionsOn } from "#test-utils/db-helpers/question-seeds.ts";
import { seedReleasedCheckoutText } from "#test-utils/kek.ts";
import { mockRequest } from "#test-utils/mocks.ts";
import {
  BLANK_SESSION_METADATA,
  paidSession,
} from "#test-utils/payment-session.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";
import {
  ourRejection,
  withRefundAnswering,
  withSucceedingRefundFor,
} from "#test-utils/rejected-charge.ts";
import {
  expectBookedExactlyOnce,
  stageReleasedSumupCheckout,
  stageSignedMultiItemSumupCheckout,
  stageSignedSumupCheckout,
  withSumupCheckoutStatus,
} from "#test-utils/sumup.ts";

const sessionFor = (paymentStatus: "failed" | "paid" | "unpaid") =>
  paidSession("session_callback", {
    metadata: {
      ...BLANK_SESSION_METADATA,
      email: "alice@example.com",
      items: '[{"e":1,"q":1,"p":1000}]',
      name: "Alice",
    },
    paymentStatus,
    provider: "sumup",
  });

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

/** Settle a staged checkout the way the released build did: it named a SumUp
 * session by the raw checkout reference. */
const settleAsReleasedBuild = async (
  checkoutId: string,
  reference: string,
): Promise<CallbackOutcome> => {
  const restore = withSumupCheckoutStatus(reference, "PAID", "txn_staged");
  try {
    const { resolved } = await resolveSumupCheckoutById(checkoutId, "Webhook");
    if (
      resolved === null ||
      typeof resolved === "string" ||
      !("paymentStatus" in resolved)
    ) {
      throw new Error("The staged checkout did not resolve to a session");
    }
    return await settlePaymentCallback({ ...resolved, id: reference });
  } finally {
    restore.restore();
  }
};

describeWithEnv("settlePaymentCallback", { db: true }, () => {
  test("replays a SumUp session that the released build booked under its raw reference, with no second booking", async () => {
    const { reference } = await stageSignedSumupCheckout("co_released");
    expect((await settleAsReleasedBuild("co_released", reference)).kind).toBe(
      "booked",
    );

    const replay = await settleStaged("co_released", reference);
    using _read = withSumupCheckoutStatus(reference, "PAID", "txn_staged");
    const returned = await handleRequest(
      mockRequest(
        `/payment/success?session_id=${encodeURIComponent(reference)}`,
      ),
    );

    expect(replay.kind).toBe("booked");
    expect(returned.headers.get("location")).toContain(
      "/payment/success?tokens=",
    );
    await expectBookedExactlyOnce();
  });

  test("takes back the text that the released build staged for a SumUp session it ended under the raw reference", async () => {
    const listing = await createTestListing({ unitPrice: 1000 });
    const [question] = await freeTextQuestionsOn(listing.id, ["Access needs?"]);
    const reference = await stageReleasedSumupCheckout(
      "co_released_text",
      releasedTextMeta(listing.id, question.id, {
        email: "alice@example.com",
        name: "Alice",
      }),
    );
    await seedReleasedCheckoutText(
      reference,
      { [String(question.id)]: "Step-free entrance" },
      new Date().toISOString(),
    );
    const stored = { error: "The price changed.", refunded: true, status: 409 };
    await reserveSession(reference);
    await markSessionFailed(reference, stored);

    const replay = await settleStaged("co_released_text", reference);

    expect(replay).toMatchObject({ kind: "settled", result: stored });
    await expectQueryRows(
      sql`SELECT session_index FROM checkout_pending_answers`,
      [],
    );
  });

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
    const session = sessionFor("unpaid");

    expect(await settlePaymentCallback(session)).toEqual({
      kind: "unpaid",
      session,
    });
  });

  test("names a declined or expired checkout apart from an unpaid one", async () => {
    // A browser that lands on a failed checkout gets the cancel page, so the
    // answer says it can never be paid rather than "not yet".
    const session = sessionFor("failed");

    expect(await settlePaymentCallback(session)).toEqual({
      kind: "failed",
      session,
    });
  });

  test("will not touch money for a paid session nothing proves is ours", async () => {
    // No valid price proof: refunding could refund another site's payment.
    const session = sessionFor("paid");

    expect(await settlePaymentCallback(session)).toEqual({
      kind: "unverifiable",
      session,
    });
  });

  test("says another request holds the reservation right now", async () => {
    // Reserved but not finalized — the two-phase lock's mid-flight window.
    // Nobody has decided anything, so the answer asks the provider again
    // rather than reporting money moved.
    const { reference, sessionId } = await stageSignedSumupCheckout("co_held");
    await reserveSession(sessionId);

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
    const { listings, reference, sessionId } =
      await stageSignedMultiItemSumupCheckout("co_first_item", 2);
    await reserveSession(sessionId);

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
      const { reference, sessionId } = await stageSignedSumupCheckout(
        `co_${stored.status}`,
      );
      await reserveSession(sessionId);
      await markSessionFailed(sessionId, stored);

      const outcome = await settleStaged(`co_${stored.status}`, reference);

      expect(outcome).toMatchObject({
        kind: "settled",
        result: { error: stored.error },
      });
    });
  }

  test("asks the provider to try again when the stored outcome says the order was unreadable", async () => {
    // A receipt whose payment row went after classification stores a 503.
    // Nothing is decided, so the answer is the unreadable one, not a refusal.
    const { reference, sessionId } = await stageSignedSumupCheckout("co_503");
    await reserveSession(sessionId);
    await markSessionFailed(sessionId, {
      error: "Payment verification failed.",
      status: 503,
    });

    expect(await settleStaged("co_503", reference)).toMatchObject({
      kind: "unreadable",
      session: { id: sessionId },
    });
  });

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
