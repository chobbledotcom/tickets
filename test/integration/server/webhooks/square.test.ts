import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import type { WebhookEvent } from "#shared/payments.ts";
import { squareApi } from "#shared/square/api.ts";
import { runSquareLinkExpiry } from "#shared/square/link-expiry-run.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { checkoutIntent, checkoutItem } from "#test-utils/checkout-items.ts";
import { releasedTextMeta } from "#test-utils/checkout-text.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { freeTextQuestionsOn } from "#test-utils/db-helpers/question-seeds.ts";
import { configureTestEmail } from "#test-utils/email.ts";
import { signedMeta, singleItem } from "#test-utils/factories.ts";
import {
  seedReleasedCheckoutText,
  seedReleasedSquareHandle,
} from "#test-utils/kek.ts";
import {
  installRecordingFetch,
  withExpectedError,
  withMocks,
} from "#test-utils/mocks.ts";
import { getProcessedPayment } from "#test-utils/processed-payments.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";
import { mockWebhookRequest } from "#test-utils/request.ts";
import { withProof } from "#test-utils/sealed-checkout.ts";
import { daysAgoIso } from "#test-utils/servicing.ts";
import { adminGet } from "#test-utils/session.ts";
import {
  setupSquare,
  squareMoney,
  withCompletedSquarePayment,
} from "#test-utils/square/fixtures.ts";
import {
  squareOrderRead,
  stubSquareWebhookVerify,
} from "#test-utils/square/outcomes.ts";

const expectWebhookResponse = async (
  event: WebhookEvent,
  orderRead: ReturnType<typeof squareOrderRead>,
  expectedOrderReads: number,
  expectedStatus: number,
): Promise<void> => {
  await setupSquare();
  await withMocks(
    () => ({
      order: stub(squareApi, "readOrder", () => Promise.resolve(orderRead)),
      payment: stub(squareApi, "readPayment"),
      verify: stubSquareWebhookVerify(event),
    }),
    async ({ order, payment }) => {
      const response = await withExpectedError(() =>
        handleRequest(
          mockWebhookRequest(
            {},
            { "x-square-hmacsha256-signature": "square-signature" },
          ),
        ),
      );
      expect(response.status).toBe(expectedStatus);
      expect(order.calls).toHaveLength(expectedOrderReads);
      expect(payment.calls).toHaveLength(0);
    },
  );
};

/** An app order's own fields, beside its origin: a ticket order that names
 * its lines, and a sealed order that names its bundle. */
const ORDER_SHAPES: [string, Record<string, string>][] = [
  ["ticket-shaped", { items: '[{"e":1,"q":1,"p":1000}]', name: "Alice" }],
  ["sealed", { bundle: "sealed-token", listing: "1" }],
];

/** The two ways a Square order carries its booking: in the order's own
 * metadata fields, or sealed in a bundle the way a Square checkout writes it.
 * Each names one place of 1000 on the listing. */
const ORDER_CARRIERS: [
  string,
  (listingId: number) => Promise<Record<string, string>>,
][] = [
  [
    "in its own fields",
    (listingId) =>
      Promise.resolve(
        signedMeta(
          {
            email: "square-replay@example.com",
            items: singleItem(listingId, 1, 1000),
            name: "Square Replay",
          },
          1000,
        ),
      ),
  ],
  [
    "sealed in a bundle",
    async (listingId) =>
      (
        await withProof(
          checkoutIntent({
            email: "square-replay@example.com",
            items: [checkoutItem({ listingId, unitPrice: 1000 })],
            name: "Square Replay",
          }),
          "square",
        )
      ).wire,
  ],
];

/** The expiry task asks Square to end the link, and Square refuses because
 * the order is paid. */
const observePaidLink = async (): Promise<void> => {
  using _end = stub(squareApi, "endLink", () =>
    Promise.resolve({
      headers: new Headers(),
      ok: false,
      status: 400,
      text: '{"errors":[{"code":"BAD_REQUEST","detail":"The order is PAID"}]}',
    }),
  );
  await runSquareLinkExpiry();
};

/** The two orders in which the paid-link answer and a prune can land before
 * the callback. */
const CLEANUP_ORDERS: [string, (() => Promise<unknown>)[]][] = [
  [
    "the expiry task sees the paid link, then a prune runs",
    [observePaidLink, runDatabasePruning],
  ],
  [
    "a prune runs, then the expiry task sees the paid link",
    [runDatabasePruning, observePaidLink],
  ],
];

describeWithEnv("Square payment webhooks", { db: true }, () => {
  it("keeps a completed payment without an order retryable", async () => {
    const event: WebhookEvent = {
      data: {
        object: {
          payment: { id: "unrelated-payment", status: "COMPLETED" },
        },
      },
      id: "unrelated-payment-event",
      type: "payment.updated",
    };

    await expectWebhookResponse(event, squareOrderRead(null), 0, 503);
  });

  it("keeps a completed payment whose order is not readable yet retryable", async () => {
    // Square named a payment it completed, so the order is ours and has not
    // caught up. A 200 here would end the redelivery and leave the buyer
    // charged with no booking.
    const event: WebhookEvent = {
      data: {
        object: {
          payment: {
            id: "lagging-payment",
            order_id: "lagging-order",
            status: "COMPLETED",
          },
        },
      },
      id: "lagging-payment-event",
      type: "payment.updated",
    };

    await expectWebhookResponse(event, squareOrderRead(null), 1, 503);
  });

  it("acknowledges a completed payment for a foreign Square order", async () => {
    const event: WebhookEvent = {
      data: {
        object: {
          payment: {
            id: "point-of-sale-payment",
            order_id: "point-of-sale-order",
            status: "COMPLETED",
          },
        },
      },
      id: "point-of-sale-event",
      type: "payment.updated",
    };

    await expectWebhookResponse(
      event,
      squareOrderRead({
        id: "point-of-sale-order",
        metadata: { source: "POINT_OF_SALE" },
        state: "COMPLETED",
        totalMoney: squareMoney(1000),
      }),
      1,
      200,
    );
  });

  it("keeps a completed payment with malformed order metadata retryable", async () => {
    const event: WebhookEvent = {
      data: {
        object: {
          payment: {
            id: "payment-private-sentinel",
            order_id: "order-private-sentinel",
            status: "COMPLETED",
          },
        },
      },
      id: "malformed-order-event",
      type: "payment.updated",
    };

    await expectWebhookResponse(
      event,
      squareOrderRead({
        id: "order-private-sentinel",
        metadata: { _origin: "localhost" },
        state: "COMPLETED",
        totalMoney: squareMoney(1000),
      }),
      1,
      503,
    );
  });

  for (const [description, priceProof] of [
    ["no price proof", undefined],
    ["a malformed price proof", "not-a-price-proof"],
  ] as const) {
    for (const [shape, order] of ORDER_SHAPES) {
      it(`keeps a ${shape} order with ${description} retryable`, async () => {
        const event: WebhookEvent = {
          data: {
            object: {
              payment: {
                id: "payment-damaged-proof",
                order_id: "order-damaged-proof",
                status: "COMPLETED",
              },
            },
          },
          id: "damaged-proof-event",
          type: "payment.updated",
        };

        await expectWebhookResponse(
          event,
          squareOrderRead({
            id: "order-damaged-proof",
            metadata: {
              _origin: "localhost",
              ...order,
              ...(priceProof === undefined ? {} : { price_proof: priceProof }),
            },
            state: "COMPLETED",
            totalMoney: squareMoney(1000),
          }),
          1,
          503,
        );
      });
    }
  }

  for (const [carried, orderMetadata] of ORDER_CARRIERS) {
    it(`books one attendee across a redelivered completed payment, with the order ${carried}`, async () => {
      await setupSquare();

      const listing = await createTestListing({
        maxAttendees: 50,
        unitPrice: 1000,
      });

      await withCompletedSquarePayment(
        "square-replay",
        await orderMetadata(listing.id),
        async (deliver, { refund }) => {
          const first = await deliver();
          expect(first.status).toBe(200);
          expect(await first.json()).toMatchObject({ processed: true });

          // The same completed webhook delivered again must book nobody twice.
          const second = await deliver();
          expect(second.status).toBe(200);
          expect(await second.json()).toMatchObject({ processed: true });

          const attendees = await getAttendeesRaw(listing.id);
          expect(attendees).toHaveLength(1);
          expect(attendees[0]?.quantity).toBe(1);

          // The replay identity of Square is the order id: it becomes the
          // processed_payments.payment_session_id, so both deliveries reserve
          // the same row.
          const row = await getProcessedPayment("order-square-replay");
          expect(row?.paymentSessionId).toBe("order-square-replay");
          expect(row?.attendeeId).toBe(attendees[0]!.id);

          // A replayed completed booking asks for no refund at all.
          expect(refund.calls).toHaveLength(0);
        },
      );
    });
  }

  for (const [cleanups, steps] of CLEANUP_ORDERS) {
    it(`a released Square link paid months later books its staged text when ${cleanups} before the callback`, async () => {
      await setupSquare();
      const listing = await createTestListing({
        fields: "email",
        maxAttendees: 5,
        unitPrice: 1000,
      });
      const [question] = await freeTextQuestionsOn(listing.id, [
        "Access needs?",
      ]);
      // The expiry task never ended the link, and the buyer pays on day 100.
      const createdAt = daysAgoIso(100);
      const session = "order-released-square";
      const text = "Step-free entrance";
      await seedReleasedCheckoutText(
        session,
        { [String(question.id)]: text },
        createdAt,
        createdAt,
      );
      await seedReleasedSquareHandle(session, "link-released", createdAt);

      for (const step of steps) await step();
      await expectQueryRows(sql`SELECT state FROM square_link_ends`, []);
      await configureTestEmail();
      const sentMail = installRecordingFetch((url) =>
        url.startsWith("https://api.resend.com/") ? new Response() : null,
      );
      try {
        await withCompletedSquarePayment(
          "released-square",
          releasedTextMeta(listing.id, question.id, {
            email: "square-buyer@example.com",
            name: "Square Buyer",
          }),
          async (deliver) => {
            expect((await deliver()).status).toBe(200);
          },
        );
      } finally {
        sentMail.restore();
      }

      const [attendee] = await getAttendeesRaw(listing.id);
      const page = await adminGet(`/admin/attendees/${attendee!.id}`);
      expectIncludesAll(await page.text(), ["Access needs?", text]);
      expectIncludesAll(String(sentMail.emailCall()?.body?.text), [
        `Access needs?: ${text}`,
      ]);
      await expectQueryRows(
        sql`SELECT session_index FROM checkout_pending_answers`,
        [],
      );
    });
  }
});
