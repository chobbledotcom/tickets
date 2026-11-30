import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { records } from "#db/record-table.ts";
import { handleRequest } from "#routes";
import { signBalanceToken } from "#shared/balance-link.ts";
import type { CheckoutIntent } from "#shared/payments.ts";
import { stripePaymentProvider } from "#shared/stripe-provider.ts";
import {
  createReserved,
  insertBareAttendee,
  postPay,
} from "#test/integration/balance-helpers.ts";
import { createReservedAttendee } from "#test-utils/balance.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockFormRequest } from "#test-utils/mocks.ts";
import { testCsrfToken } from "#test-utils/session.ts";
import { setupStripe } from "#test-utils/settings.ts";

describeWithEnv("server (public balance page) > POST", { db: true }, () => {
  test("POST refuses a reservation with no real booking line", async () => {
    await setupStripe();
    const reservation = await records.attendee_statuses.insert({
      isReservation: true,
      name: "Reserved",
      reservationAmount: "10%",
    });
    // No quantity > 0 line means nothing real to pay into, so the balance is not
    // publicly payable — checkout must not start against a phantom listing.
    const attendeeId = await insertBareAttendee(reservation.id, 1500);
    const token = await signBalanceToken(attendeeId);
    const response = await postPay(token);
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), "no tickets to pay for");
  });

  test("POST rejects an invalid csrf token", async () => {
    const attendeeId = await createReserved(1500);
    const token = await signBalanceToken(attendeeId);
    const response = await handleRequest(
      mockFormRequest(`/pay/${token}`, { csrfToken: "invalid" }, ""),
    );
    assertStringIncludes(await response.text(), "not valid");
  });

  test("POST starts a checkout for the balance", async () => {
    await setupStripe();
    const attendeeId = await createReserved(1500);
    const token = await signBalanceToken(attendeeId);
    const response = await handleRequest(
      mockFormRequest(
        `/pay/${token}`,
        { csrfToken: await testCsrfToken() },
        "",
      ),
    );
    // Redirects to the hosted checkout (302/303) on success.
    assertArrayIncludes([302, 303], [response.status]);
    assertStringIncludes(response.headers.get("location") ?? "", "http");
  });

  test("POST builds a fee-free balance checkout intent for the outstanding amount", async () => {
    await setupStripe();
    const { attendeeId, listingId } = await createReservedAttendee(1500, {
      listingName: "Workshop Ticket",
      quantity: 2,
    });
    const token = await signBalanceToken(attendeeId);
    // Capture the intent the balance POST hands the provider, then stop the flow.
    let captured: CheckoutIntent | undefined;
    const checkoutStub = stub(
      stripePaymentProvider,
      "createCheckoutSession",
      (intent) => {
        captured = intent;
        return Promise.resolve({ error: "captured" });
      },
    );
    try {
      await postPay(token);
    } finally {
      checkoutStub.restore();
    }
    // A single "Remaining balance" line at the outstanding amount, no booking
    // fee, no PII — the exact contract the customer is charged against. The
    // line states its tickets unit: a balance settles money already owed and
    // buys no plan months whatever the referenced listing sells.
    expect(captured).toEqual({
      address: "",
      balanceAttendeeId: attendeeId,
      date: null,
      email: "",
      feeSubtotal: 0,
      items: [
        {
          listingId,
          name: "Remaining balance",
          purchaseUnit: { kind: "tickets" },
          quantity: 1,
          slug: "balance",
          unitPrice: 1500,
        },
      ],
      name: "Balance payment",
      phone: "",
      special_instructions: "",
      // A balance settles money already owed, so the intent freezes No tax:
      // the owed amount was priced when the booking was made.
      taxPolicy: { mode: "none" },
    });
  });

  test("POST rejects an invalid CSRF token before checkout", async () => {
    const attendeeId = await createReserved(1500);
    const token = await signBalanceToken(attendeeId);
    const response = await handleRequest(
      mockFormRequest(`/pay/${token}`, { csrfToken: "wrong-token" }, ""),
    );
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), "not valid");
  });

  test("POST shows an error when no payment provider is configured", async () => {
    const attendeeId = await createReserved(1500);
    const token = await signBalanceToken(attendeeId);
    const response = await postPay(token);
    assertStringIncludes(await response.text(), "not valid");
  });

  test("POST rejects an invalid CSRF token before checking the balance", async () => {
    await setupStripe();
    const attendeeId = await createReserved(1500);
    const token = await signBalanceToken(attendeeId);
    const response = await handleRequest(
      mockFormRequest(`/pay/${token}`, { csrfToken: "bad-token" }, ""),
    );
    assertStringIncludes(await response.text(), "not valid");
  });

  for (const [answer, result] of [
    ["refuses the checkout", { error: "boom" }],
    ["gives no checkout session", null],
  ] as const) {
    test(`POST shows an error when the provider ${answer}`, async () => {
      await setupStripe();
      const attendeeId = await createReserved(1500);
      const token = await signBalanceToken(attendeeId);
      const checkoutStub = stub(
        stripePaymentProvider,
        "createCheckoutSession",
        () => Promise.resolve(result),
      );
      try {
        const response = await postPay(token);
        assertStringIncludes(await response.text(), "not valid");
      } finally {
        checkoutStub.restore();
      }
    });
  }
});
