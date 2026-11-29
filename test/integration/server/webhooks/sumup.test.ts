import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { queryAll } from "#db/client.ts";
import type { LineTextAnswer, TextAnswer } from "#db/question-types.ts";
import {
  getAttendeeLineAnswers,
  getAttendeeTextAnswers,
} from "#db/questions/attendee-answers/reads.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { requireValue } from "#shared/required-value.ts";
import { sumupApi } from "#shared/sumup.ts";
import { attendeeIds, bookWithTypedNotes } from "#test/blackbox/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { deactivateTestListing } from "#test-utils/db-helpers/listings.ts";
import { logLogged, useDebugLogSpy } from "#test-utils/debug-log.ts";
import { configureTestEmail } from "#test-utils/email.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { mockRequest, mockWebhookRequest } from "#test-utils/mocks.ts";
import { runWrite } from "#test-utils/raw-db.ts";
import { setupSumUp } from "#test-utils/settings.ts";
import {
  expectBookedExactlyOnce,
  makeSumupClient,
  readSumupOrder,
  stageSignedSumupCheckout,
  withSumupClient,
} from "#test-utils/sumup.ts";

const paymentReturn = (sessionId: string) =>
  mockRequest(`/payment/success?session_id=${encodeURIComponent(sessionId)}`);

describeWithEnv("server webhooks > SumUp", { db: true }, () => {
  // The waiting page speaks through debug output, and a normal provider
  // state must not page the owner, so capture both channels.
  const errors = setupErrorSpy();
  const debugSpy = useDebugLogSpy();

  /** Stage a real, signed checkout mapped to the id the callbacks name, and
   * hand back the listing it was staged for — the tests that change the
   * listing have to change that one, not another. */
  const stageSumupCheckout = () => stageSignedSumupCheckout("co_e2e");

  /** Unsigned SumUp webhook listing for the staged checkout. */
  const sumupWebhookEvent = {
    event_type: "CHECKOUT_STATUS_CHANGED",
    id: "co_e2e",
  };

  /** Stub SumUp's checkout lookup for the staged `reference` with the given
   * outcome — the end-to-end and cancel-page tests share everything but the
   * status/transactionId. */
  const stubRetrieveCheckoutById = (
    reference: string,
    status: "FAILED" | "PAID" | "PENDING",
    transactionId: string,
    currency = "GBP",
  ) =>
    stub(sumupApi, "readCheckoutById", () =>
      Promise.resolve({
        resource: {
          amountMinor: 1000,
          currency,
          reference,
          status,
          transactionId,
        },
        status: "found" as const,
      }),
    );

  test("processes an unsigned SumUp webhook end to end, idempotently", async () => {
    const { reference } = await stageSumupCheckout();
    const restore = stubRetrieveCheckoutById(reference, "PAID", "txn_e2e");
    try {
      const response = await handleRequest(
        mockWebhookRequest(sumupWebhookEvent),
      );
      expect(response.status).toBe(200);
      expect((await response.json()).processed).toBe(true);

      // A retried webhook resolves to the already-created attendee
      const retry = await handleRequest(mockWebhookRequest(sumupWebhookEvent));
      expect((await retry.json()).processed).toBe(true);
    } finally {
      restore.restore();
    }
  });

  test("acknowledges a verified pending webhook without decrypting its order", async () => {
    const { reference } = await stageSumupCheckout();
    await runWrite(
      sql`UPDATE sumup_checkouts SET metadata = ${"not encrypted"} WHERE sumup_id = ${"co_e2e"}`,
    );
    const restore = stubRetrieveCheckoutById(reference, "PENDING", "");
    try {
      const response = await postSumupWebhook();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "pending" });
    } finally {
      restore.restore();
    }
  });

  test("keeps typed answers sealed until the callback writes a receipt", async () => {
    const owner = createApp(inProcess);
    await owner.logIn();
    await setupSumUp();
    const api = await openApi(owner);
    const listing = await addListing(api, {
      fields: "email",
      max_attendees: 10,
      max_quantity: 4,
      name: "Typed answers",
      unit_price: 1000,
    });
    let reference = "";
    let returnUrl = "";
    let texts: { booking: TextAnswer[]; lines: LineTextAnswer[] } | undefined;
    const hostedUrl = "https://pay.sumup.com/sealed";
    await withSumupClient(
      makeSumupClient({
        create: (body) => {
          const request = body as Record<string, unknown>;
          reference = String(request.checkout_reference);
          returnUrl = String(request.redirect_url);
          return Promise.resolve({
            hosted_checkout_url: hostedUrl,
            id: "co_e2e",
          });
        },
      }),
      async () => {
        const { sent, texts: notes } = await bookWithTypedNotes(owner, listing);
        expect(sent.location).toBe(hostedUrl);
        texts = notes;
      },
    );

    const sessionId = new URL(returnUrl).searchParams.get("session_id");
    assert(sessionId);
    expect(reference).toMatch(/^[a-f\d-]{36}$/u);
    expect(returnUrl).not.toContain(reference);
    expect(
      logLogged(debugSpy, `Checkout created id=co_e2e sessionId=${sessionId}`),
    ).toBe(true);
    expect(logLogged(debugSpy, reference)).toBe(false);
    assert(texts);
    const notes = [...texts.booking, ...texts.lines].map(({ text }) => text);
    expect(await queryAll(sql`SELECT id FROM strings`)).toEqual([]);
    const stagedRows = await queryAll(
      sql`SELECT reference_index, wrapped_key, metadata, sumup_id FROM sumup_checkouts`,
    );
    expect(stagedRows).toEqual([
      expect.objectContaining({
        reference_index: sessionId,
        sumup_id: "co_e2e",
      }),
    ]);
    const atRest = JSON.stringify(stagedRows);
    for (const secret of [reference, ...notes]) {
      expect(atRest).not.toContain(secret);
    }
    expect(await readSumupOrder("co_e2e", sessionId)).toBeNull();
    const order = await readSumupOrder("co_e2e", reference);
    assert(order?.checkout_text_answers);
    expect(JSON.parse(order.checkout_text_answers)).toEqual(texts);

    await configureTestEmail();
    const emails: string[] = [];
    const mail = stubFetch((url, init) => {
      expect(url).toBe("https://api.resend.com/emails");
      emails.push(String(init?.body));
      return new Response();
    });
    const paid = stubRetrieveCheckoutById(reference, "PAID", "txn_sealed");
    try {
      const first = await postSumupWebhook();
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({ processed: true });
      assertEquals(emails.length, 1, errors.lastMessage());
      for (const text of notes) expect(emails[0]).toContain(text);

      const receipt = await readSumupOrder("co_e2e", reference);
      expect(receipt).toEqual({
        _origin: "localhost",
        _receipt: "1",
        items: JSON.stringify([{ e: listing.id, p: 1000, q: 1 }]),
        listing: String(listing.id),
        price_proof: expect.any(String),
      });
      expect(
        await queryAll(
          sql`SELECT reference_index, sumup_id FROM sumup_checkouts`,
        ),
      ).toEqual([{ reference_index: sessionId, sumup_id: "co_e2e" }]);
      expect(
        await queryAll(sql`SELECT payment_session_id FROM processed_payments`),
      ).toEqual([{ payment_session_id: sessionId }]);

      const replay = await postSumupWebhook();
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ processed: true });
      expect(await readSumupOrder("co_e2e", reference)).toEqual(receipt);
      expect(emails).toHaveLength(1);
      await expectBookedExactlyOnce();
      const [id] = await attendeeIds(api, listing);
      assert(id);
      expect(
        await getAttendeeTextAnswers(id, await getTestPrivateKey()),
      ).toEqual(
        new Map(
          texts.booking.map(({ questionId, text }) => [questionId, text]),
        ),
      );
      const lineAnswers = await getAttendeeLineAnswers(id, getTestPrivateKey);
      expect(lineAnswers).toHaveLength(texts.lines.length);
      expect(lineAnswers).toMatchObject(texts.lines);
      expect(await queryAll(sql`SELECT id FROM strings`)).toHaveLength(3);
    } finally {
      paid.restore();
      mail.restore();
    }
  });

  /** POST an unsigned callback for `id` and expect the fixed refusal with no
   * SumUp fetch — the shared contract for every id refused locally. Its body
   * never says why verification failed, and the payload is never echoed into
   * a log or acknowledged. */
  const expectRefusedLocally = async (id: string) => {
    await stageSumupCheckout();
    const fetchStub = stub(sumupApi, "readCheckoutById", () =>
      Promise.resolve({ status: "missing" as const }),
    );
    try {
      const response = await handleRequest(
        mockWebhookRequest({ event_type: "CHECKOUT_STATUS_CHANGED", id }),
      );
      expect(response.status).toBe(503);
      expect(response.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      expect(await response.text()).toBe("Payment verification failed");
      expect(fetchStub.calls.length).toBe(0);
    } finally {
      fetchStub.restore();
    }
  };

  test("refuses an oversized SumUp checkout id with the fixed response", () =>
    expectRefusedLocally("x".repeat(256)));

  test("refuses unknown SumUp checkout ids retryably without fetching from the API", () =>
    // The same refusal covers a real callback racing our staging write.
    expectRefusedLocally("co_spam"));

  test("shows the cancel page when a SumUp payment fails", async () => {
    const { reference, sessionId } = await stageSumupCheckout();
    const restore = stubRetrieveCheckoutById(reference, "FAILED", "");
    try {
      const response = await handleRequest(paymentReturn(sessionId));
      await expectHtmlResponse(response, 200, "Payment Cancelled");
    } finally {
      restore.restore();
    }
  });

  test("renders the waiting page when the return lands before payment confirms", async () => {
    const { reference, sessionId } = await stageSumupCheckout();
    const restore = stubRetrieveCheckoutById(reference, "PENDING", "");
    try {
      const response = await handleRequest(paymentReturn(sessionId));

      expect(response.status).toBe(200);
      // The page's copy and link contract live with the classify and
      // template tests; this route-level leg proves the staged row opened,
      // the reload scheduled itself, and no error was paged.
      assertStringIncludes(
        await response.text(),
        "30;url=/payment/success?session_id=",
      );
      expect(logLogged(debugSpy, "not confirmed yet")).toBe(true);
      expect(errors.contains("E_PAYMENT_SESSION")).toBe(false);
    } finally {
      restore.restore();
    }
  });

  test("the same return books successfully once the callback completes it", async () => {
    const { reference, sessionId } = await stageSumupCheckout();
    let status: "PAID" | "PENDING" = "PENDING";
    const restore = stub(sumupApi, "readCheckoutById", () =>
      Promise.resolve({
        resource: {
          amountMinor: 1000,
          currency: "GBP",
          reference,
          status,
          transactionId: "txn_e2e",
        },
        status: "found" as const,
      }),
    );
    try {
      const waiting = await handleRequest(paymentReturn(sessionId));
      // Nothing booked yet: the payment is unconfirmed, so the buyer is
      // still waiting rather than holding a ticket.
      expect(waiting.status).toBe(200);
      assert(!(await waiting.text()).includes('data-payment-result="success"'));

      status = "PAID";
      const booked = await handleRequest(mockWebhookRequest(sumupWebhookEvent));
      expect((await booked.json()).processed).toBe(true);
      await expectBookedExactlyOnce();

      // Re-checking the exact same return now books for the browser: it
      // redirects to the ticket tokens and the success page behind them.
      const returned = await handleRequest(paymentReturn(sessionId));
      expect(returned.status).toBe(302);
      const tokensLocation = returned.headers.get("location") ?? "";
      assertStringIncludes(tokensLocation, "/payment/success?tokens=");
      const success = await handleRequest(mockRequest(tokensLocation));
      expect(success.status).toBe(200);
      assertStringIncludes(
        await success.text(),
        'data-payment-result="success"',
      );
      await expectBookedExactlyOnce();
    } finally {
      restore.restore();
    }
  });

  /** Keep the transaction's refund events stale until the test makes the
   * returned money visible. The real SumUp adapter interprets them. */
  const stubRefundRead = (returned: () => boolean) =>
    stub(sumupApi, "readTransactionMoney", () =>
      Promise.resolve({
        resource: {
          amount: 10,
          currency: "GBP",
          refundEvents: returned() ? [{ amount: 10, status: "REFUNDED" }] : [],
        },
        status: "found" as const,
      }),
    );

  const installRefundObservation = (returned: () => boolean) => ({
    read: stubRefundRead(returned),
    send: stub(sumupApi, "refundTransaction", () =>
      Promise.resolve({ kind: "sent" as const }),
    ),
  });

  /** A callback for a staged checkout. */
  const postSumupWebhook = (): Promise<Response> =>
    handleRequest(mockWebhookRequest(sumupWebhookEvent));

  const expectOneRefundAcrossRetries = async (
    reference: string,
    transactionId: string,
    currency = "GBP",
  ): Promise<void> => {
    const checkout = stubRetrieveCheckoutById(
      reference,
      "PAID",
      transactionId,
      currency,
    );
    let returned = false;
    const refund = installRefundObservation(() => returned);
    try {
      expect((await postSumupWebhook()).status).toBe(503);
      expect((await postSumupWebhook()).status).toBe(503);
      expect(refund.send.calls).toHaveLength(1);

      returned = true;
      // Assert body and status together: on a failure the body says which
      // 503 came back (busy page, refund failed, verification refused).
      const settled = await postSumupWebhook();
      expect({
        body: await settled.text(),
        status: settled.status,
      }).toMatchObject({ status: 200 });
      expect(refund.send.calls).toHaveLength(1);
    } finally {
      refund.send.restore();
      refund.read.restore();
      checkout.restore();
    }
  };

  test("does not send a rejected SumUp charge twice while its first refund is not yet visible", async () => {
    const text = "Call my parent";
    const { reference } = await stageSignedSumupCheckout("co_e2e", 1000, {
      booking: [{ questionId: 7, text }],
    });
    expect(await readSumupOrder("co_e2e", reference)).toMatchObject({
      checkout_text_answers: expect.stringContaining(text),
    });

    await expectOneRefundAcrossRetries(reference, "txn_rejected_once", "GB");

    const redacted = requireValue(
      await readSumupOrder("co_e2e", reference),
      "No redacted SumUp order",
    );
    expect(redacted.name).toBe("Alice");
    expect(Object.keys(redacted)).not.toContain("checkout_text_answers");
  });

  test("does not release a reserved failed booking into a second SumUp refund", async () => {
    const { listing, reference } = await stageSumupCheckout();
    await deactivateTestListing(listing.id);
    await expectOneRefundAcrossRetries(reference, "txn_reserved_once");
  });

  test("shares one SumUp refund between a browser return and webhook", async () => {
    const { reference, sessionId } = await stageSumupCheckout();
    const checkout = stubRetrieveCheckoutById(
      reference,
      "PAID",
      "txn_callback_race",
      "GB",
    );
    const refund = installRefundObservation(() => false);
    try {
      const [browser, webhook] = await Promise.all([
        handleRequest(paymentReturn(sessionId)),
        postSumupWebhook(),
      ]);
      expect([browser.status, webhook.status]).toEqual([503, 503]);
      expect(refund.send.calls).toHaveLength(1);
      expect(
        await queryAll<{
          refund_revision: number;
          refund_state_name: string;
        }>(sql`SELECT refund_revision, refund_state_name FROM payment_charges`),
      ).toEqual([{ refund_revision: 3, refund_state_name: "observing" }]);
    } finally {
      refund.send.restore();
      refund.read.restore();
      checkout.restore();
    }
  });

  for (const [name, providerCallLanded] of [
    ["before its provider call", false],
    ["after its provider call", true],
  ] as const) {
    test(`does not repeat a keyless refund after crashing ${name}`, async () => {
      const { reference } = await stageSumupCheckout();
      const checkout = stubRetrieveCheckoutById(
        reference,
        "PAID",
        `txn_crash_${providerCallLanded}`,
        "GB",
      );
      let returned = false;
      let attempts = 0;
      let providerCalls = 0;
      const read = stubRefundRead(() => returned);
      const refund = stub(sumupApi, "refundTransaction", () => {
        attempts += 1;
        if (providerCallLanded) providerCalls += 1;
        if (attempts === 1) {
          throw new Error(`simulated crash ${name}`);
        }
        return Promise.resolve({
          kind: "uncertain" as const,
          reason: "network_error" as const,
        });
      });
      try {
        await expect(postSumupWebhook()).rejects.toThrow(
          `simulated crash ${name}`,
        );
        expect((await postSumupWebhook()).status).toBe(503);
        expect(attempts).toBe(1);
        expect(providerCalls).toBe(providerCallLanded ? 1 : 0);

        returned = true;
        const settled = await postSumupWebhook();
        expect({
          body: await settled.text(),
          status: settled.status,
        }).toMatchObject({ status: 200 });
        expect(attempts).toBe(1);
      } finally {
        refund.restore();
        read.restore();
        checkout.restore();
      }
    });
  }
});
