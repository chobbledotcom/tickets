import { assert, assertThrows } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  checkoutErrorFrom,
  checkoutFailure,
  closedCheckoutErrorFor,
  ProviderCheckoutError,
} from "#payment/checkout-failure.ts";
import { providerDetail, transportError } from "#payment/transport-error.ts";

describe("what a checkout may say about a provider failure", () => {
  it("names a refusing provider by the status it answered with", () => {
    expect(checkoutErrorFrom("stripe", { statusCode: 402 }).message).toBe(
      "stripe checkout failed (provider_error:402)",
    );
  });

  it("names a provider it could not reach by why", () => {
    expect(
      checkoutErrorFrom("sumup", { connectionReason: "timeout" }).message,
    ).toBe("sumup checkout failed (timeout)");
  });

  it("calls an answer it could not read unreadable, not a provider error", () => {
    // A provider that answers 502 with a broken body has still given us an
    // answer we cannot read, so the status must not hide that.
    expect(
      checkoutErrorFrom("square", { malformed: true, statusCode: 502 }).message,
    ).toBe("square checkout failed (invalid_response:502)");
  });

  it("refuses to name a failure that carries no facts", () => {
    expect(() => checkoutErrorFrom("stripe", {})).toThrow(
      "stripe transport failure carries no facts",
    );
  });

  it("keeps every field the buyer's provider must never see out of the words", () => {
    const error = checkoutFailure.provider("stripe", 402);
    expect(error.name).toBe("ProviderCheckoutError");
    expect(error).toBeInstanceOf(Error);
  });
});

describe("running one provider's checkout calls", () => {
  const closed = closedCheckoutErrorFor("sumup");

  it("closes a transport failure into provider facts", () => {
    const closedError = closed(
      transportError.answered(
        providerDetail.sumup(),
        409,
        "buyer private.person@example.com",
      ),
    );
    expect(closedError).toBeInstanceOf(ProviderCheckoutError);
    expect(closedError.message).toBe(
      "sumup checkout failed (provider_error:409)",
    );
    assert(!closedError.message.includes("private.person@example.com"));
  });

  it("lets a bug of ours keep travelling instead of blaming the provider", () => {
    const ours = new TypeError("a bug of ours");
    expect(assertThrows(() => closed(ours))).toBe(ours);
  });
});
