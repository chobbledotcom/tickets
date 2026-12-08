import { delay } from "#shared/now.ts";

/** Passed to a {@link retryWithBackoff} error handler for each failed attempt. */
export type RetryContext = {
  /** Zero-based attempt index that just failed. */
  attempt: number;
  /** Whether another attempt follows (false once the backoffs are exhausted). */
  willRetry: boolean;
};

/**
 * `backoffMs.length` is the number of RETRIES, so there are one more attempts
 * than delays.
 *
 * `onError` can throw to abort: to propagate a non-retryable error, or to swap
 * in a friendlier one once `willRetry` is false. If it does not throw and the
 * retries run out, the last error is rethrown unchanged.
 */
export const retryWithBackoff = async <T>(
  fn: () => Promise<T>,
  backoffMs: readonly number[],
  onError: (error: unknown, context: RetryContext) => void,
): Promise<T> => {
  for (const [attempt, waitMs] of backoffMs.entries()) {
    try {
      return await fn();
    } catch (error) {
      onError(error, { attempt, willRetry: true });
      await delay(waitMs);
    }
  }
  return fn().catch((error: unknown) => {
    onError(error, { attempt: backoffMs.length, willRetry: false });
    throw error;
  });
};
