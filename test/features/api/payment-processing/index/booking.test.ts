import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { spy, stub } from "@std/testing/mock";
import { hmacHash } from "#crypto/hashing.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { execute, queryOne } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { settlePaymentCallback } from "#routes/api/payment-callback.ts";
import { processPaymentSession } from "#routes/api/payment-processing/index.ts";
import type { ValidatedSession } from "#routes/api/webhook-types.ts";
import { setSuppressDebugLogs } from "#shared/log-settings.ts";
import { stageDue, storedRow } from "#test/shared/square/link-end-helpers.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { dropAttendeeBookings } from "#test-utils/db-helpers/booking-shapes.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  seedListingLevelQuestion,
  seedQuestion,
} from "#test-utils/db-helpers/question-seeds.ts";
import { createFreeTextQuestion } from "#test-utils/db-helpers/questions.ts";
import { configureTestEmail } from "#test-utils/email.ts";
import { withEnv } from "#test-utils/env.ts";
import { signedMeta } from "#test-utils/factories.ts";
import { useFetchStub } from "#test-utils/fetch-stub.ts";
import { seedReleasedCheckoutText } from "#test-utils/kek.ts";
import {
  expectSessionFailed,
  getProcessedPayment,
} from "#test-utils/processed-payments.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  expectScheduledResponse,
  scheduledRequest,
  TEST_SCHEDULED_KEY,
} from "#test-utils/scheduled.ts";
import { setupStripe } from "#test-utils/settings.ts";
import { stripeRefundRequestShape } from "#test-utils/stripe/fixtures.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";
import { stubRefundPayment } from "#test-utils/webhooks/stripe.ts";
import {
  bookingIntent,
  expectStoredRefund,
  ledgeredPaymentWithoutReservation,
  singleListingPayment,
  trustedPayment,
} from "./helpers.ts";

const pruneAgedSquareOrder = async (sessionId: string): Promise<void> => {
  using _key = withEnv({ SCHEDULED_TASK_KEY: TEST_SCHEDULED_KEY });
  const index = await hmacHash(sessionId);
  await execute(
    sql`UPDATE checkout_bundles
        SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-100 days')
        WHERE session_index = ${index}`,
  );
  await execute(
    sql`UPDATE maintenance_tasks SET next_run_at = 0 WHERE name = 'database_pruning'`,
  );
  await expectScheduledResponse(await scheduledRequest(), 204);
};

describeWithEnv("payment processing booking outcomes", { db: true }, () => {
  const fetch = useFetchStub();

  const checkoutWithTypedAnswer = async (id: string) => {
    const { data: paid, listing } = await singleListingPayment(id, 1000);
    const questionId = await createFreeTextQuestion([listing.id]);
    const textAnswers = {
      booking: [{ questionId, text: "Arriving late" }],
      lines: [],
    };
    const bundle = await sealCheckoutBundle({
      ...paid.session.metadata,
      checkout_text_answers: JSON.stringify(textAnswers),
    });
    const data = {
      ...paid,
      intent: { ...paid.intent, textAnswers },
      session: {
        ...paid.session,
        metadata: { ...paid.session.metadata, bundle },
      },
    };
    return { bundle, data, listing, textAnswers };
  };

  test("creates one paid booking and replays it without a duplicate", async () => {
    const id = "cs_direct_booking";
    const { data, listing } = await singleListingPayment(id, 1000);
    await configureTestEmail();

    await withRequestContext(async () => {
      const first = await processPaymentSession(id, data);
      expect(first.success).toBe(true);
      if (!first.success) throw new Error(first.error);
      expect(first.listingId).toBe(listing.id);
      expect(first.ticketTokens).toHaveLength(1);
      expect(first.ticketTokens[0]).toMatch(/^[A-Za-z0-9_-]+$/);

      // The redelivery finds the booking already exists: it answers 200 and
      // runs nothing again — no second booking, no second email.
      expect(await processPaymentSession(id, data)).toEqual(first);
      expect((await getProcessedPayment(id))?.attendeeId).toBe(
        first.attendee.id,
      );
    });
    // Exactly one confirmation email went out across both deliveries: the
    // queued sends flush when the request context ends.
    expect(fetch.callCount()).toBe(1);

    const attendees = await getAttendeesRaw(listing.id);
    expect(attendees).toHaveLength(1);
    expect(attendees[0]?.quantity).toBe(1);
    expect(attendees[0]?.price_paid).toBe(1000);
    // The batch wrote the registration activity exactly once. Queueing the
    // sends adds no second copy: the post-commit path writes nothing.
    expect(
      (await getAllActivityLog()).filter((entry) =>
        entry.message.includes("Customer registered"),
      ),
    ).toHaveLength(1);
  });

  test("a receipt that no payment row backs books nobody and stays retryable", async () => {
    const id = "cs_receipt_without_row";
    const { data, listing } = await singleListingPayment(id, 1000);

    const result = await withRequestContext(() =>
      processPaymentSession(id, { ...data, receipt: true }),
    );

    expect([result.success, result.success ? 0 : result.status]).toEqual([
      false,
      503,
    ]);
    expect(await getAttendeesRaw(listing.id)).toHaveLength(0);
    expect(await getProcessedPayment(id)).toBeNull();
  });

  /** A paid booking costs three database calls, answered or not. The
   * answers, the questions-record, and the activity lines ride the create
   * batch — one write fewer than before the batch carried them, because the
   * post-commit queue writes nothing, and a send-free booking runs no
   * pending-flag clear batch — so an answered booking costs the same as a
   * bare one. */
  const expectBookedInThreeCalls = async (
    id: string,
    data: ValidatedSession,
  ): Promise<void> => {
    const calls = await countDatabaseCalls(3, async () => {
      expect((await processPaymentSession(id, data)).success).toBe(true);
    });
    expect(calls).toBe(3);
  };

  test("creates an unanswered paid booking in three database calls", async () => {
    const id = "cs_direct_booking_budget";
    const { data } = await singleListingPayment(id, 1000);
    await expectBookedInThreeCalls(id, data);
  });

  test("creates and answers a paid booking in three database calls", async () => {
    const id = "cs_direct_answered_booking_budget";
    const { data, listing } = await singleListingPayment(id, 1000);
    const {
      answers: [answer],
    } = await seedQuestion({
      answers: ["Soup"],
      displayType: "select",
      listingIds: [listing.id],
      text: "Meal?",
    });
    data.intent.listingAnswerIds = { [String(listing.id)]: [answer.id] };
    await expectBookedInThreeCalls(id, data);
  });

  for (const pruneFirst of [true, false]) {
    test(`the first Square email includes ticket answers when cleanup runs ${pruneFirst ? "before" : "after"} settlement`, async () => {
      const id = "sq_staged_ticket_answers";
      const listing = await createTestListing({
        maxAttendees: 5,
        unitPrice: 1000,
      });
      const intent = bookingIntent([{ e: listing.id, p: 1000, q: 1 }]);
      const data = trustedPayment(id, intent, 1000, "square");
      const { question } = await seedListingLevelQuestion(
        [listing.id],
        "Pupil name",
        "quantity",
      );
      const bundle = await sealCheckoutBundle({
        ...data.session.metadata,
        checkout_text_answers: JSON.stringify({
          booking: [],
          lines: [
            {
              listingId: listing.id,
              packageGroupId: 0,
              parentListingId: 0,
              questionId: question.id,
              text: "Ava",
              unit: 0,
            },
          ],
        }),
      });
      await linkCheckoutBundleToSession(bundle, id);
      data.session.metadata = signedMeta(
        {
          bundle,
          listing: String(listing.id),
          name: "",
        },
        1000,
      );
      if (pruneFirst) await pruneAgedSquareOrder(id);
      else await stageDue(id);
      expect(await queryOne(sql`SELECT id FROM strings LIMIT 1`)).toBeNull();
      await configureTestEmail();
      await withRequestContext(async () => {
        expect(await settlePaymentCallback(data.session)).toMatchObject({
          kind: "booked",
        });
      });
      expect(await openCheckoutBundle(bundle)).toEqual({
        record: {
          _origin: "localhost",
          _receipt: "1",
          items: JSON.stringify(intent.items),
        },
        status: "opened",
      });
      if (!pruneFirst) {
        expect(await storedRow(id)).toBeNull();
        await pruneAgedSquareOrder(id);
      }
      expect(fetch.callCount()).toBe(1);
      expect(
        await queryOne(sql`SELECT id FROM strings LIMIT 1`),
      ).not.toBeNull();
      assertStringIncludes(
        fetch.getFetchJsonBody().text,
        `Pupil name (${listing.name}, item 1): Ava`,
      );
    });
  }

  test("a failed create batch writes nothing and keeps the sealed answers", async () => {
    const id = "cs_batch_fails";
    const { bundle, data, listing, textAnswers } =
      await checkoutWithTypedAnswer(id);
    // The create batch is the atomic boundary: answers, activity lines, and
    // flags ride it, so a failure anywhere in it leaves no booking, no
    // answers, no activity line, and no flags behind.
    using _create = stub(attendeesApi, "createBookingAtomic", () =>
      Promise.reject(new Error("batch failed")),
    );

    await expect(processPaymentSession(id, data)).rejects.toThrow(
      "batch failed",
    );

    expect(await getAttendeesRaw(listing.id)).toHaveLength(0);
    expect(await queryOne(sql`SELECT 1 FROM answers_at_booking LIMIT 1`)).toBe(
      null,
    );
    expect(await queryOne(sql`SELECT 1 FROM strings LIMIT 1`)).toBeNull();
    expect(
      (await getAllActivityLog()).filter((entry) =>
        entry.message.includes("Customer registered"),
      ),
    ).toEqual([]);
    expect(await openCheckoutBundle(bundle)).toMatchObject({
      record: { checkout_text_answers: JSON.stringify(textAnswers) },
      status: "opened",
    });
    // The reservation was released, so the redelivery starts fresh.
    expect(
      await queryOne(
        sql`SELECT 1 FROM processed_payments WHERE payment_session_id = ${id}`,
      ),
    ).toBeNull();
  });

  test("heals a missing reservation from the durable booking ledger", async () => {
    const id = "cs_direct_ledger_replay";
    const { attendeeId, data, listing } =
      await ledgeredPaymentWithoutReservation(id, 700);
    setSuppressDebugLogs(false);
    using debug = spy(console, "debug");
    try {
      expect(await processPaymentSession(id, data)).toEqual({
        attendee: { id: attendeeId },
        listingId: listing.id,
        success: true,
        ticketTokens: [],
      });
    } finally {
      setSuppressDebugLogs(null);
    }

    expect((await getProcessedPayment(id))?.attendeeId).toBe(attendeeId);
    expect(await getAttendeesRaw(listing.id)).toHaveLength(1);
    expect(
      debug.calls.some((call) =>
        String(call.args[0]).endsWith(
          `[Payment] Replayed already-ledgered session ${id}`,
        ),
      ),
    ).toBe(true);
  });

  test("acknowledges ledger money whose booking was deleted", async () => {
    const id = "cs_direct_orphan";
    const { attendeeId, data, listing } =
      await ledgeredPaymentWithoutReservation(id, 700);
    await dropAttendeeBookings(attendeeId);
    await execute(sql`DELETE FROM attendees WHERE id = ${attendeeId}`);

    expect(await processPaymentSession(id, data)).toEqual({
      detail: `Ledger already records session ${id} with no live booking (listing ${listing.id})`,
      error: "This payment has already been processed.",
      status: 200,
      success: false,
    });
    expect(await getAttendeesRaw(listing.id)).toHaveLength(0);
  });

  test("keeps and refunds every signed line when its listing was deleted", async () => {
    await setupStripe();
    const id = "cs_direct_deleted_listing";
    const { data, listing } = await singleListingPayment(id, 900);
    await execute(sql`DELETE FROM listings WHERE id = ${listing.id}`);
    using refund = stubRefundPayment("re_deleted", 900);

    const result = await processPaymentSession(id, data);
    expect(result).toEqual({
      detail: `Listing not found for a signed session (session=${id})`,
      error:
        "We couldn't complete your booking, so we've saved your details and a member of our team can help you rebook.",
      refunded: true,
      status: 200,
      success: false,
    });
    expect(refund.calls[0]?.args).toEqual([
      stripeRefundRequestShape(`pi_${id}`, 900),
    ]);
    expect(
      await queryOne<{ listing_id: number; quantity: number }>(
        sql`SELECT listing_id, quantity FROM listing_attendees WHERE listing_id = ${listing.id}`,
      ),
    ).toEqual({ listing_id: listing.id, quantity: 0 });
    await expectSessionFailed(id);
  });

  test("redacts the sealed answers and takes back staged text when a session ends refunded", async () => {
    await setupStripe();
    const id = "cs_direct_refunded_answers";
    const { bundle, data, listing } = await checkoutWithTypedAnswer(id);
    await seedReleasedCheckoutText(
      id,
      { "1": "Arriving late" },
      new Date().toISOString(),
    );
    await execute(sql`DELETE FROM listings WHERE id = ${listing.id}`);
    using _refund = stubRefundPayment("re_refunded_answers", 1000);

    const result = await processPaymentSession(id, data);

    expect(result).toMatchObject({ refunded: true, success: false });
    expect(await openCheckoutBundle(bundle)).toEqual({
      record: {
        _origin: "localhost",
        _receipt: "1",
        items: JSON.stringify(data.intent.items),
      },
      status: "opened",
    });
    await expectQueryRows(
      sql`SELECT session_index FROM checkout_pending_answers`,
      [],
    );
  });

  test("keeps a charge-mismatched booking and records a terminal refund", async () => {
    await setupStripe();
    const id = "cs_direct_charge_mismatch";
    const { data: paid, listing } = await singleListingPayment(id, 1000);
    const data = {
      ...paid,
      verdict: { agreed: 900, verdict: "mismatch" as const },
    };
    using refund = stubRefundPayment("re_mismatch");

    const result = await processPaymentSession(id, data);
    await expectStoredRefund(
      result,
      {
        detail: "Provider charged 1000 but signed total was 900",
        listingId: listing.id,
        sessionId: id,
      },
      refund,
    );
  });
});
