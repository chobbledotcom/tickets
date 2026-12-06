import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { retryWithBackoff } from "#shared/retry.ts";

describe("retryWithBackoff", () => {
  it("returns the result without invoking onError when fn succeeds first try", async () => {
    let onErrorCalls = 0;
    const result = await retryWithBackoff(
      () => Promise.resolve("ok"),
      [1, 1],
      () => {
        onErrorCalls++;
      },
    );
    expect(result).toBe("ok");
    expect(onErrorCalls).toBe(0);
  });

  it("retries after a failure and resolves, reporting willRetry", async () => {
    let attempts = 0;
    const seen: boolean[] = [];
    const result = await retryWithBackoff(
      () => {
        attempts++;
        return attempts < 3
          ? Promise.reject(new Error("transient"))
          : Promise.resolve("recovered");
      },
      [1, 1],
      (_error, { willRetry }) => {
        seen.push(willRetry);
      },
    );
    expect(result).toBe("recovered");
    expect(attempts).toBe(3);
    expect(seen).toEqual([true, true]);
  });

  it("rethrows the last error once the backoffs are exhausted", async () => {
    let attempts = 0;
    await expect(
      retryWithBackoff(
        () => {
          attempts++;
          return Promise.reject(new Error("never settles"));
        },
        [1, 1],
        () => {},
      ),
    ).rejects.toThrow("never settles");
    // One initial attempt plus one per backoff entry.
    expect(attempts).toBe(3);
  });

  it("aborts immediately when onError throws", async () => {
    let attempts = 0;
    await expect(
      retryWithBackoff(
        () => {
          attempts++;
          return Promise.reject(new Error("non-retryable"));
        },
        [1, 1],
        (error) => {
          throw error;
        },
      ),
    ).rejects.toThrow("non-retryable");
    expect(attempts).toBe(1);
  });

  it("waits for the backoff delay before the next attempt", async () => {
    using time = new FakeTime();
    let attempts = 0;
    const promise = retryWithBackoff(
      () => {
        attempts++;
        return attempts < 2
          ? Promise.reject(new Error("transient"))
          : Promise.resolve("ok");
      },
      [1000],
      () => {},
    );
    // Flush microtasks: the first attempt has failed and is now parked on the
    // 1000ms backoff, so the retry must not have run yet.
    await time.tickAsync(0);
    expect(attempts).toBe(1);
    // Only once the backoff elapses does the next attempt fire.
    await time.tickAsync(1000);
    expect(await promise).toBe("ok");
    expect(attempts).toBe(2);
  });

  it("lets onError swap in a different error on the final attempt", async () => {
    await expect(
      retryWithBackoff(
        () => Promise.reject(new Error("raw")),
        [],
        (_error, { willRetry }) => {
          if (!willRetry) throw new Error("friendly");
        },
      ),
    ).rejects.toThrow("friendly");
  });

  it("reports the zero-based attempt index to onError on every failure", async () => {
    using time = new FakeTime();
    const seen: number[] = [];
    const outcome = expect(
      retryWithBackoff(
        () => Promise.reject(new Error("always")),
        [1, 1, 1],
        (_error, { attempt }) => {
          seen.push(attempt);
        },
      ),
    ).rejects.toThrow("always");
    // Drive each backoff off the fake clock instead of real timers.
    await time.tickAsync(1);
    await time.tickAsync(1);
    await time.tickAsync(1);
    await outcome;
    // One call per failed attempt, including the final one that gives up.
    expect(seen).toEqual([0, 1, 2, 3]);
  });
});
