// effects: pure
/**
 * Expected validation errors thrown after a write transaction starts.
 * Kept pure so callers and tests that only construct or match this error never
 * pull in the database client.
 */

import { namedError } from "#shared/named-error.ts";

/** The database and the request handler share the exact trigger refusal. */
export const BOOKING_STOCK_CONFLICT = "The booking has reserved stock";

/** An expected validation failure found after a write transaction starts. */
export class TransactionValidationError extends namedError(
  "TransactionValidationError",
) {}

/** The record state prevents a write with valid input. */
export class TransactionConflictError extends TransactionValidationError {}

/** Stops the containing write when a check has something to say about it.
 *  A check that finds nothing wrong answers null, and the write carries on. */
export const refuseTheWriteOn = (
  error: string | null,
  Refusal = TransactionValidationError,
): void => {
  if (error) throw new Refusal(error);
};

/** The same check, wrapped so the caller runs it and stops on what it finds. */
export const refusingTheWriteOn =
  <TArgs extends unknown[]>(
    check: (...args: TArgs) => Promise<string | null>,
    Refusal = TransactionValidationError,
  ): ((...args: TArgs) => Promise<void>) =>
  async (...args) =>
    refuseTheWriteOn(await check(...args), Refusal);
