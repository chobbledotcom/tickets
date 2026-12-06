// effects: pure
/**
 * Database busy error type and transient retry backoff ladders.
 */

import { namedError } from "#shared/named-error.ts";

/** Raised when a write fails because the database stays locked after retries. */
export class DatabaseBusyError extends namedError("DatabaseBusyError") {
  constructor() {
    super("the database is too busy to complete this write");
  }
}

/** Backoff milliseconds before each retry on a remote database. */
export const TRANSIENT_ERROR_BACKOFF_MS = [50, 150, 350] as const;

/** Backoff milliseconds before each retry on a local file database. */
export const FILE_TRANSIENT_ERROR_BACKOFF_MS = [
  ...TRANSIENT_ERROR_BACKOFF_MS,
  700,
  1400,
] as const;

/** Most physical database attempts made for one retryable remote operation. */
export const DATABASE_MAX_ATTEMPTS = TRANSIENT_ERROR_BACKOFF_MS.length + 1;
