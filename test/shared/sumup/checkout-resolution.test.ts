import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { isSessionRejection } from "#payment/validated-session.ts";
import {
  resolveSumupCheckoutById,
  toSumupPaymentStatus,
} from "#shared/sumup/checkout-resolution.ts";
import { sumupApi } from "#shared/sumup/index.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { logLogged, useDebugLogSpy } from "#test-utils/debug-log.ts";
import {
  makeSumupCheckoutDue,
  stageSignedSumupCheckout,
  stageSumupCheckout,
  withSumupCheckoutStatus,
} from "#test-utils/sumup.ts";

describeWithEnv("sumup checkout resolution", { db: true }, () => {
  const debug = useDebugLogSpy();
  /** Ask the way the webhook asks. */
  const resolve = (id: string) => resolveSumupCheckoutById(id, "Webhook");

  it("reads a paid checkout back as a session to settle", async () => {
    const { reference, sessionId } = await stageSignedSumupCheckout("co_ok");
    await makeSumupCheckoutDue("co_ok");
    using _restore = withSumupCheckoutStatus(reference, "PAID", "txn_ok");
    const { reading, resolved } = await resolve("co_ok");

    expect(reading).toBe("PAID");
    expect(isSessionRejection(resolved)).toBe(false);
    expect(resolved).toMatchObject({
      id: sessionId,
      paymentStatus: "paid",
      provider: "sumup",
    });
  });

  it("names the runner that asked in a refusal", async () => {
    // A recovery check's refusal must not read as a webhook's: which one
    // was running says whether a customer was waiting on the answer.
    await resolveSumupCheckoutById("", "SumUp");

    expect(logLogged(debug, "[SumUp]")).toBe(true);
    expect(logLogged(debug, "[Webhook]")).toBe(false);
  });

  it("keeps SumUp's own word for a checkout nobody has paid", async () => {
    // "skip" alone would lose the difference between not-yet and never, which
    // is the difference between asking again and closing the row.
    const { reference } = await stageSignedSumupCheckout("co_pending");
    using _restore = withSumupCheckoutStatus(reference, "PENDING", "");
    const { reading, resolved } = await resolve("co_pending");

    expect(reading).toBe("PENDING");
    expect(resolved).toBe("skip");
  });

  it("keeps SumUp's own word for a checkout that expired", async () => {
    const { reference } = await stageSignedSumupCheckout("co_expired");
    using _restore = withSumupCheckoutStatus(reference, "EXPIRED", "");
    expect((await resolve("co_expired")).reading).toBe("EXPIRED");
  });

  it("calls a read it could not make unusable, never unpaid", async () => {
    await stageSignedSumupCheckout("co_down");
    using _restore = stub(sumupApi, "readCheckoutById", () =>
      Promise.resolve({
        reason: "provider_error" as const,
        status: "unavailable" as const,
      }),
    );
    expect(await resolve("co_down")).toEqual({
      reading: "unusable",
      resolved: "retry",
    });
  });

  it("refuses an id no staging write could have produced", async () => {
    using fetched = stub(sumupApi, "readCheckoutById");
    expect(await resolve("")).toEqual({
      reading: "unusable",
      resolved: "retry",
    });
    // Refused before it costs an API call.
    expect(fetched.calls).toHaveLength(0);
  });

  it("treats a 255-byte id like any other staged checkout", async () => {
    const longId = "x".repeat(255);
    const { reference, sessionId } = await stageSignedSumupCheckout(longId);
    using _restore = withSumupCheckoutStatus(reference, "PAID", "txn_long");
    const { resolved } = await resolve(longId);

    expect(resolved).toMatchObject({ id: sessionId, paymentStatus: "paid" });
  });

  it("refuses an oversized id without reading anything, even when staged", async () => {
    // The bound is the cheap refusal — no staged-row lookup, no API call —
    // and a row carrying such an id must not change that.
    const longId = "x".repeat(256);
    const { reference } = await stageSignedSumupCheckout(longId);
    void reference;
    using fetched = stub(sumupApi, "readCheckoutById");
    expect(await resolve(longId)).toEqual({
      reading: "unusable",
      resolved: "retry",
    });
    expect(fetched.calls).toHaveLength(0);
  });

  it("refuses a checkout this site never staged", async () => {
    using fetched = stub(sumupApi, "readCheckoutById");
    expect((await resolve("co_stranger")).reading).toBe("unusable");
    expect(fetched.calls).toHaveLength(0);
  });

  it("keeps SumUp's word when its reference does not open our row", async () => {
    // SumUp contradicting itself about a checkout we created: we cannot read
    // the booking, but we still know it says the money was taken.
    await stageSignedSumupCheckout("co_wrong_ref");
    using _restore = withSumupCheckoutStatus(
      "not-our-reference",
      "PAID",
      "txn",
    );
    expect(await resolve("co_wrong_ref")).toEqual({
      reading: "PAID",
      resolved: "retry",
    });
  });

  it("does not report an expired status for a different reference", async () => {
    await stageSignedSumupCheckout("co_wrong_ref");
    using _restore = withSumupCheckoutStatus(
      "not-our-reference",
      "EXPIRED",
      "",
    );
    expect(await resolve("co_wrong_ref")).toEqual({
      reading: "unusable",
      resolved: "retry",
    });
  });
});

describeWithEnv("sumup session building", { db: true }, () => {
  it("maps SumUp's words to the shared payment words", () => {
    expect(toSumupPaymentStatus("PAID")).toBe("paid");
    expect(toSumupPaymentStatus("PENDING")).toBe("unpaid");
    expect(toSumupPaymentStatus("EXPIRED")).toBe("failed");
    expect(toSumupPaymentStatus("FAILED")).toBe("failed");
  });

  it("refuses a charge whose money the boundary cannot read", async () => {
    // A paid charge with no amount must still reach the refund path, so this
    // is a rejection rather than a thrown-away read.
    await stageSumupCheckout();
    using _restore = withSumupCheckoutStatus("ref", "PAID", "txn", {
      amountMinor: null,
    });
    const { resolved } = await resolveSumupCheckoutById("co_1", "Webhook");
    expect(isSessionRejection(resolved)).toBe(true);
  });
});
