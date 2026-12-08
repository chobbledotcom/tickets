import { assert } from "@std/assert";
import { expect } from "@std/expect";
import type { PaymentProviderType } from "#types";

type CheckoutFailureReason =
  | "invalid_response"
  | "network_error"
  | "provider_error"
  | "timeout";

type ExpectedCheckoutFailure = {
  readonly provider: PaymentProviderType;
  readonly reason: CheckoutFailureReason;
  readonly statusCode?: number | undefined;
};

/** Read one promised failure without weakening its value or type. */
const thrownFrom = async (promise: Promise<unknown>): Promise<unknown> => {
  let didThrow = false;
  let thrown: unknown;
  try {
    await promise;
  } catch (error) {
    didThrow = true;
    thrown = error;
  }
  if (!didThrow) throw new Error("Expected the checkout to fail");
  return thrown;
};

/** Prove a provider failure stayed loud but crossed no free-form diagnostics. */
export const expectClosedCheckoutFailure = async (
  promise: Promise<unknown>,
  expected: ExpectedCheckoutFailure,
  privateValues: readonly string[] = [],
  original?: unknown,
): Promise<void> => {
  const thrown = await thrownFrom(promise);
  if (!(thrown instanceof Error)) throw new Error("Checkout threw a non-error");
  if (original !== undefined) expect(thrown).not.toBe(original);
  expect(thrown.name).toBe("ProviderCheckoutError");
  const suffix =
    expected.statusCode === undefined ? "" : `:${expected.statusCode}`;
  expect(thrown.message).toBe(
    `${expected.provider} checkout failed (${expected.reason}${suffix})`,
  );
  for (const field of ["cause", "requestId", "body", "error"]) {
    expect(Reflect.get(thrown, field)).toBe(undefined);
  }
  for (const value of privateValues) {
    assert(!String(thrown).includes(value));
    assert(!String(thrown.stack).includes(value));
  }
};

/** Prove an application failure was not disguised as a provider response. */
export const expectSameThrown = async (
  promise: Promise<unknown>,
  expected: unknown,
): Promise<void> => {
  expect(await thrownFrom(promise)).toBe(expected);
};
