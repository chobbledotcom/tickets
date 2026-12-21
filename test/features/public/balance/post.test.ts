import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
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
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectSeeOther } from "#test-utils/assertions.ts";
import { createReservedAttendee } from "#test-utils/balance.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { setupStripe } from "#test-utils/settings.ts";

describeWithEnv("server (public balance page) > POST", { db: true }, () => {
  it("POST refuses a reservation with no real booking line", async () => {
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
    expect(response.status).toBe(409);
    expect(response.headers.has("location")).toBe(false);
    assertStringIncludes(await response.text(), "no items to pay for");
  });

  it("POST distinguishes an invalid link from a settled order", async () => {
    const invalid = await postPay("bal1.invalid.token");
    expect(invalid.status).toBe(404);
    assertStringIncludes(await invalid.text(), "not valid");
    const attendeeId = await createReserved(0);
    const settled = await postPay(await signBalanceToken(attendeeId));
    expect(settled.status).toBe(409);
    assertStringIncludes(await settled.text(), "Nothing to pay");
  });

  it("POST starts a checkout for the balance", async () => {
    await setupStripe();
    const attendeeId = await createReserved(1500);
    const token = await signBalanceToken(attendeeId);
    const response = await postPay(token);
    expectSeeOther(response, /^https?:\/\//);
  });

  it("POST builds a fee-free balance checkout intent for the outstanding amount", async () => {
    await setupStripe();
    const { attendeeId, listingId } = await createReservedAttendee(1500, {
      listingName: "Workshop Ticket",
      quantity: 2,
    });
    const token = await signBalanceToken(attendeeId);
    // Capture the intent the balance POST hands the provider, then stop the flow.
    let captured: CheckoutIntent | undefined;
    {
      using _checkoutStub = stub(
        stripePaymentProvider,
        "createCheckoutSession",
        (intent) => {
          captured = intent;
          return Promise.resolve({ error: "captured" });
        },
      );
      await postPay(token);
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

  it("POST rejects an invalid CSRF token before checkout", async () => {
    await setupStripe();
    const attendeeId = await createReserved(1500);
    const token = await signBalanceToken(attendeeId);
    using checkoutStub = stub(
      stripePaymentProvider,
      "createCheckoutSession",
      () => Promise.resolve({ error: "unexpected checkout" }),
    );
    const response = await handleRequest(
      mockFormRequest(`/pay/${token}`, { csrfToken: "wrong-token" }, ""),
    );
    const html = await expectFormError(response, "Invalid or expired", 403);
    expect(html).not.toContain("Workshop Ticket");
    expect(checkoutStub.calls).toHaveLength(0);
    const retry = await handleRequest(
      mockFormRequest(`/pay/${token}`, { csrfToken: extractCsrfToken(html)! }),
    );
    await expectFormError(retry, "unexpected checkout");
    expect(checkoutStub.calls).toHaveLength(1);
  });

  it("POST shows an error when no payment provider is configured", async () => {
    const attendeeId = await createReserved(1500);
    const token = await signBalanceToken(attendeeId);
    const response = await postPay(token);
    await expectFormError(response, "not configured", 503);
  });

  for (const [answer, result, status, message] of [
    ["refuses the checkout", { error: "boom" }, 422, "boom"],
    [
      "gives no checkout session",
      null,
      502,
      "Failed to create payment session",
    ],
  ] as const) {
    it(`POST shows an error when the provider ${answer}`, async () => {
      await setupStripe();
      const attendeeId = await createReserved(1500);
      const token = await signBalanceToken(attendeeId);
      using _checkoutStub = stub(
        stripePaymentProvider,
        "createCheckoutSession",
        () => Promise.resolve(result),
      );
      const response = await postPay(token);
      const html = await expectFormError(response, message, status);
      expect(html).toContain(`action="/pay/${token}"`);
    });
  }
});
