// effects: pure
import {
  type ProviderFailure,
  providerFailureOf,
} from "#payment/provider-failures.ts";
import type { ProviderRead } from "#payment/provider-read.ts";
import {
  judgedBy,
  providerResourceReader,
  type Rung,
  refuseUnless,
} from "#payment/provider-resource-read.ts";

/** Translate a known Square read failure, leaving internal bugs unclaimed. */
const squareReadFailure = (error: unknown): ProviderRead<never> | undefined =>
  providerFailureOf(error)?.read;

/** Translate a known Square refund failure, leaving internal bugs unclaimed. */
export const squareRefundFailure = (
  error: unknown,
): ProviderFailure["refund"] | undefined => providerFailureOf(error)?.refund;

/** Read one Square resource by expected id, refusing mismatched ids first. */
export const readSquareById = <Client, Value>(
  getClient: () => Promise<Client | null>,
  expectedId: string,
  fetch: (client: Client) => Promise<Value | null | undefined>,
  idOf: (value: Value) => string,
  extraRungs: readonly Rung<Value>[] = [],
): Promise<ProviderRead<Value>> =>
  providerResourceReader(getClient, squareReadFailure)(
    fetch,
    judgedBy([
      refuseUnless(
        "mismatched_id",
        (value: Value) => idOf(value) === expectedId,
      ),
      ...extraRungs,
    ]),
  );
