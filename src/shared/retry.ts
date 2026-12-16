import { delay } from "#shared/now.ts";
import { type Result, tryResultAsync } from "#shared/result.ts";

/** Passed to a {@link retryWithBackoff} error handler for each failed attempt. */
export type RetryContext = {
  /** Zero-based attempt index that just failed. */
  attempt: number;
  /** Whether another attempt follows (false once the backoffs are exhausted). */
  willRetry: boolean;
};

type DelayFn = (ms: number) => Promise<void>;

/** Poll `attemptFn` until `isDone(value)` holds or `backoffMs` delays are
 * exhausted, returning the final attempt's value. */
export const pollWithBackoff = async <T>(
  attemptFn: (attempt: number) => Promise<T>,
  isDone: (value: T) => boolean,
  backoffMs: readonly number[],
  wait: DelayFn = delay,
): Promise<T> => {
  for (const [attempt, waitMs] of backoffMs.entries()) {
    const value = await attemptFn(attempt);
    if (isDone(value)) return value;
    await wait(waitMs);
  }
  return attemptFn(backoffMs.length);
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
  fn: (attempt: number) => Promise<T>,
  backoffMs: readonly number[],
  onError: (error: unknown, context: RetryContext) => void,
): Promise<T> => {
  const outcome = await pollWithBackoff<Result<T, unknown>>(
    async (attempt) => {
      const result = await tryResultAsync(() => fn(attempt));
      if (!result.ok) {
        onError(result.error, {
          attempt,
          willRetry: attempt < backoffMs.length,
        });
      }
      return result;
    },
    (result) => result.ok,
    backoffMs,
  );
  if (outcome.ok) return outcome.value;
  throw outcome.error;
};
