import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { CRYPTO_CONCURRENCY, mapConcurrent } from "#shared/concurrency.ts";
import { makeCounter } from "#shared/counter.ts";

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("mapConcurrent", () => {
  it("caps bulk crypto concurrency at 8", () => {
    expect(CRYPTO_CONCURRENCY).toBe(8);
  });

  it("keeps at most the configured number of calls in flight and preserves order", async () => {
    const items = [1, 2, 3, 4];
    const gates = items.map(() => Promise.withResolvers<void>());
    const started = makeCounter();

    const pending = mapConcurrent(2, async (item: number) => {
      started.next();
      await gates[item - 1]!.promise;
      return item * 10;
    })(items);

    await flushMicrotasks();
    expect(started.current()).toBe(2);

    gates[0]!.resolve();
    await flushMicrotasks();
    expect(started.current()).toBe(3);

    gates[1]!.resolve();
    await flushMicrotasks();
    expect(started.current()).toBe(4);

    gates[2]!.resolve();
    gates[3]!.resolve();
    expect(await pending).toEqual([10, 20, 30, 40]);
  });

  it("handles an empty list without running the callback", async () => {
    const calls = makeCounter();
    const results = await mapConcurrent(
      CRYPTO_CONCURRENCY,
      async (n: number) => {
        calls.next();
        return n;
      },
    )([]);

    expect(results).toEqual([]);
    expect(calls.current()).toBe(0);
  });

  it("propagates an error from a failing item", async () => {
    await expect(
      mapConcurrent(2, async (item: number) => {
        if (item === 2) throw new Error("boom");
        return item;
      })([1, 2, 3]),
    ).rejects.toThrow("boom");
  });
});
