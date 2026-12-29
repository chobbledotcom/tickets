import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bookingResultResponse } from "#features/api/helpers.ts";
import { expectCorsHeaders } from "#test-utils/api/helpers.ts";
import { makeTestAttendee } from "#test-utils/factories.ts";

describe("bookingResultResponse", () => {
  it("answers a reservation with the ticket link and the balance left to collect", async () => {
    const response = bookingResultResponse({
      attendee: makeTestAttendee({
        remaining_balance: 1500,
        ticket_token: "tok123",
      }),
      kind: "reserved",
    });
    expect(response.status).toBe(200);
    expectCorsHeaders(response);
    expect(await response.json()).toEqual({
      booking: {
        amountOwed: 1500,
        ticketToken: "tok123",
        ticketUrl: "/t/tok123",
      },
    });
  });

  it("answers a checkout with the hosted checkout URL", async () => {
    const response = bookingResultResponse({
      checkoutUrl: "https://pay.example/session",
      kind: "checkout",
      sessionId: "cs_test",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      booking: { checkoutUrl: "https://pay.example/session" },
    });
  });

  it("answers sold out with 409 and the shared sold-out message", async () => {
    const response = bookingResultResponse({ kind: "sold_out" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Sorry, not enough spots available",
    });
  });

  it("answers a provider refusal with 400 and the provider's own message", async () => {
    const response = bookingResultResponse({
      error: "Card country not supported",
      kind: "checkout_refused",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Card country not supported",
    });
  });

  it("answers an order refusal with 400 and the refusal message", async () => {
    const response = bookingResultResponse({
      error: "Plans need card payment.",
      kind: "refused",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Plans need card payment.",
    });
  });

  it("answers a refusal with no words with 500 and the generic message", async () => {
    const response = bookingResultResponse({ error: "", kind: "refused" });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Failed to create payment session",
    });
  });

  it("answers a missing session with 500 and the generic message", async () => {
    const response = bookingResultResponse({ kind: "checkout_failed" });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Failed to create payment session",
    });
  });
});
