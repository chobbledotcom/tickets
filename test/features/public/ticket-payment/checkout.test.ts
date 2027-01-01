import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy, stub } from "@std/testing/mock";
import { buildTicketListing } from "#booking/model.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import {
  checkAvailability,
  runCheckoutFlow,
} from "#features/public/ticket-payment.ts";
import {
  type CheckoutIntent,
  type CheckoutSessionResult,
  paymentsApi,
} from "#payment/index.ts";
import { setSuppressDebugLogs } from "#shared/logger/settings.ts";
import { stripePaymentProvider } from "#shared/stripe/provider.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const intent: CheckoutIntent = {
  address: "",
  date: null,
  email: "buyer@example.com",
  items: [],
  name: "Buyer",
  phone: "",
  special_instructions: "",
};

type CheckoutFailure = { message: string; status: number };

const captureCheckout = async (
  run: (
    onError: (message: string, status: number) => Response,
  ) => Promise<Response>,
) => {
  setSuppressDebugLogs(false);
  using debug = spy(console, "debug");
  let failure: CheckoutFailure | undefined;
  const response = await run((message, status) => {
    failure = { message, status };
    return new Response("error");
  });
  return {
    failure,
    messages: debug.calls.map((call) =>
      String(call.args[0]).replace(/^\[[0-9a-f]{4}\] /, ""),
    ),
    response,
  };
};

const captureProviderCheckout = async (result: CheckoutSessionResult) => {
  using _configured = stub(
    paymentsApi,
    "getConfiguredProvider",
    () => "stripe" as const,
  );
  using _checkout = stub(stripePaymentProvider, "createCheckoutSession", () =>
    Promise.resolve(result),
  );
  return await withRequestContext(
    () =>
      captureCheckout((onError) => runCheckoutFlow("test", intent, onError)),
    { baseUrl: "https://tickets.example" },
  );
};

describe("runCheckoutFlow", () => {
  afterEach(() => setSuppressDebugLogs(null));

  it("reports the missing-provider status and logs the failed start", async () => {
    using configured = stub(paymentsApi, "getConfiguredProvider", () => null);
    const result = await captureCheckout((onError) =>
      runCheckoutFlow("test", intent, onError),
    );

    expect(configured.calls).toHaveLength(1);
    expect(result.failure).toEqual({
      message: "Payments are not configured. Please contact the administrator.",
      status: 500,
    });
    expect(result.messages).toEqual([
      "[Payment] Starting test checkout",
      "[Payment] No payment provider configured in settings",
      "[Payment] No payment provider configured for test checkout",
    ]);
  });

  it("logs the session id but not the hosted checkout URL", async () => {
    const result = await captureProviderCheckout({
      checkoutUrl: "https://pay.example/session",
      sessionId: "session",
    });

    expect(result.response.headers.get("Location")).toBe(
      "https://pay.example/session",
    );
    expect(result.messages).toEqual([
      "[Payment] Starting test checkout",
      "[Payment] Resolving payment provider: stripe",
      "[Payment] Using provider=stripe for test",
      "[Payment] Creating checkout session baseUrl=https://tickets.example",
      "[Payment] Checkout result for test: session=session",
    ]);
  });

  it("reports and logs a provider validation error", async () => {
    const result = await captureProviderCheckout({ error: "Invalid order" });

    expect(result.failure).toEqual({ message: "Invalid order", status: 400 });
    expect(result.messages).toEqual([
      "[Payment] Starting test checkout",
      "[Payment] Resolving payment provider: stripe",
      "[Payment] Using provider=stripe for test",
      "[Payment] Creating checkout session baseUrl=https://tickets.example",
      "[Payment] Checkout validation error for test: Invalid order",
    ]);
  });

  it("reports and logs an empty provider result", async () => {
    const result = await captureProviderCheckout(null);

    expect(result.failure).toEqual({
      message: "Failed to create payment session. Please try again.",
      status: 500,
    });
    expect(result.messages).toEqual([
      "[Payment] Starting test checkout",
      "[Payment] Resolving payment provider: stripe",
      "[Payment] Using provider=stripe for test",
      "[Payment] Creating checkout session baseUrl=https://tickets.example",
      "[Payment] Checkout result for test: null",
      "[Payment] Checkout redirect failed for test: no session URL",
    ]);
  });
});

it("checkAvailability uses a one-day dateless booking by default", async () => {
  using check = stub(attendeesApi, "checkBatchAvailability", () =>
    Promise.resolve(true),
  );
  const listing = testListingWithCount({ id: 7 });

  expect(
    await checkAvailability(
      [buildTicketListing(listing, false, undefined)],
      new Map([[listing.id, 2]]),
    ),
  ).toBe(true);
  expect(check.calls[0]!.args).toEqual([
    [{ date: null, durationDays: 1, listingId: 7, quantity: 2 }],
    undefined,
  ]);
});
