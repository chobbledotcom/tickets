import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { validatedPaymentSession } from "#payment/validated-session.ts";
import { ErrorCode } from "#shared/logger.ts";
import {
  cachedClientFactory,
  createWithClient,
  PaymentUserError,
  parseWebhookPayload,
} from "#shared/payment-helpers.ts";
import type { SessionMetadata } from "#shared/payments.ts";
import {
  debugMessages,
  useDebugLogSpy,
  useErrorLogSpy,
} from "#test-utils/debug-log.ts";

describe("payment-helpers", () => {
  const debugSpy = useDebugLogSpy();

  describe("cachedClientFactory", () => {
    it("logs missing configuration and the chosen creation message", async () => {
      let config: string | null = null;
      const cache = cachedClientFactory({
        create: (value: string) => ({ value }),
        createMessage: () => "",
        getConfig: () => config,
        isSameConfig: (a, b) => a === b,
        missingMessage: "No secret key configured",
        provider: "Stripe",
      });

      expect(await cache.getClient()).toBeNull();
      config = "secret";
      expect(await cache.getClient()).toEqual({ value: "secret" });
      expect(debugMessages(debugSpy())).toEqual([
        "[Stripe] No secret key configured",
        "[Stripe] ",
      ]);
    });

    it("reuses and logs the cached client", async () => {
      const client = { value: "secret" };
      let createCalls = 0;
      const cache = cachedClientFactory({
        create: () => {
          createCalls += 1;
          return client;
        },
        getConfig: () => "secret",
        isSameConfig: (a, b) => a === b,
        missingMessage: "No secret key configured",
        provider: "Stripe",
      });

      expect(await cache.getClient()).toBe(client);
      expect(await cache.getClient()).toBe(client);
      expect(createCalls).toBe(1);
      expect(debugMessages(debugSpy())).toEqual([
        "[Stripe] Creating new Stripe client",
        "[Stripe] Using cached Stripe client",
      ]);
    });
  });

  describe("createWithClient", () => {
    const errorSpy = useErrorLogSpy();

    it("returns null when client is null", async () => {
      const withClient = createWithClient(() => Promise.resolve(null));
      const result = await withClient(
        () => Promise.resolve("value"),
        ErrorCode.PAYMENT_CHECKOUT,
      );
      expect(result).toBeNull();
    });

    it("passes client to operation", async () => {
      const withClient = createWithClient(() =>
        Promise.resolve({ token: "abc" }),
      );
      expect(
        await withClient(
          (c) => Promise.resolve(`got-${c.token}`),
          ErrorCode.PAYMENT_CHECKOUT,
        ),
      ).toBe("got-abc");
    });

    it("returns null on operation error, re-throws PaymentUserError", async () => {
      const withClient = createWithClient(() =>
        Promise.resolve({ token: "abc" }),
      );
      expect(
        await withClient(
          () => Promise.reject(new Error("fail")),
          ErrorCode.PAYMENT_CHECKOUT,
        ),
      ).toBeNull();
      await expect(
        withClient(
          () => Promise.reject(new PaymentUserError("Phone invalid")),
          ErrorCode.PAYMENT_CHECKOUT,
        ),
      ).rejects.toMatchObject({
        message: "Phone invalid",
        name: "PaymentUserError",
      });
    });

    it("propagates errors selected by the provider", async () => {
      const protocolError = new TypeError("Malformed provider response");
      const withClient = createWithClient(
        () => Promise.resolve({ token: "abc" }),
        { shouldPropagate: (error) => error === protocolError },
      );

      await expect(
        withClient(
          () => Promise.reject(protocolError),
          ErrorCode.PAYMENT_CHECKOUT,
        ),
      ).rejects.toBe(protocolError);
    });

    it("logs unknown for a rejection that is not an Error", async () => {
      const withClient = createWithClient(() =>
        Promise.resolve({ token: "abc" }),
      );

      expect(
        await withClient(
          () => Promise.reject("provider 500 page"),
          ErrorCode.PAYMENT_CHECKOUT,
        ),
      ).toBeNull();
      expect(errorSpy().calls[0]?.args[0]).toBe(
        '[Error] E_PAYMENT_CHECKOUT detail="unknown"',
      );
    });
  });

  it("validatedPaymentSession includes a supplied creation time", () => {
    const createdAt = "2026-07-19T12:00:00.000Z";
    const build = validatedPaymentSession({
      amountTotal: 1000,
      createdAt,
      currency: "GBP",
      id: "session-1",
      metadata: { items: "[]", name: "Alice" } as SessionMetadata,
      paymentReference: "payment-1",
      paymentStatus: "paid",
      provider: "stripe",
    });

    expect(build).toEqual(expect.objectContaining({ createdAt }));
  });

  const readIdField = (body: unknown) => {
    const posted = body as { id: string };
    return { data: { object: { id: posted.id } }, id: posted.id, type: "x" };
  };

  it("parseWebhookPayload returns the invalid JSON error", () => {
    expect(
      parseWebhookPayload("not JSON", ErrorCode.PAYMENT_CHECKOUT, readIdField),
    ).toEqual({ error: "Invalid JSON payload", valid: false });
  });

  it("parseWebhookPayload hands the parsed body to its provider", () => {
    expect(
      parseWebhookPayload(
        '{"id":"evt_1"}',
        ErrorCode.PAYMENT_CHECKOUT,
        readIdField,
      ),
    ).toEqual({
      listing: { data: { object: { id: "evt_1" } }, id: "evt_1", type: "x" },
      valid: true,
    });
  });

  it("parseWebhookPayload refuses JSON its provider cannot read", () => {
    expect(
      parseWebhookPayload("{}", ErrorCode.PAYMENT_CHECKOUT, () => null),
    ).toEqual({ error: "Invalid JSON payload", valid: false });
  });

  it("parseWebhookPayload records the body its provider could not read", () => {
    const errorSpy = spy(console, "error");
    try {
      parseWebhookPayload("{}", ErrorCode.PAYMENT_CHECKOUT, () => null);
      expect(errorSpy.calls[0]?.args[0]).toBe(
        '[Error] E_PAYMENT_CHECKOUT detail="JSON payload is not an event"',
      );
    } finally {
      errorSpy.restore();
    }
  });

  // A bug in the reading step is ours, not a payload the provider mangled, so
  // it must not come back as the invalid-JSON refusal.
  it("parseWebhookPayload lets a broken reading step throw", () => {
    expect(() =>
      parseWebhookPayload("{}", ErrorCode.PAYMENT_CHECKOUT, () => {
        throw new Error("reading step is broken");
      }),
    ).toThrow("reading step is broken");
  });
});
