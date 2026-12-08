// effects: pure
/**
 * Bounded-concurrency async mapping.
 *
 * Uses `promise-limit` so bulk cryptography never queues thousands of
 * simultaneous native operations in an edge isolate.
 */

import promiseLimit from "promise-limit";

/** Maximum concurrent owner-key cryptographic operations in a bulk pass. */
export const CRYPTO_CONCURRENCY = 8;

/** Run an async mapper with at most `concurrency` calls in flight. */
export const mapConcurrent =
  <T, U>(concurrency: number, fn: (item: T) => Promise<U>) =>
  (items: readonly T[]): Promise<U[]> => {
    const limit = promiseLimit<U>(concurrency);
    return Promise.all(items.map((item) => limit(() => fn(item))));
  };
