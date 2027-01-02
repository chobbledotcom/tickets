import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { requestBatchCache } from "#shared/request/cache.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

/** A batch lookup that answers `id -> id * 10` and records what it was asked
 * for, so a test can prove which ids actually reached the database. */
const countingLookup = () => {
  const asked: number[][] = [];
  const cache = requestBatchCache<number>((ids) => {
    asked.push([...ids]);
    return Promise.resolve(new Map(ids.map((id) => [id, id * 10])));
  });
  return { asked, cache };
};

describe("requestBatchCache", () => {
  it("answers every id it is asked for", async () => {
    const { cache } = countingLookup();
    await withRequestContext(async () => {
      expect([...(await cache.getMany([2, 1]))]).toEqual([
        [2, 20],
        [1, 10],
      ]);
    });
  });

  it("serves primed entries without looking them up", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(async () => {
      cache.prime(
        new Map([
          [1, 15],
          [2, 25],
        ]),
      );
      expect([...(await cache.getMany([2, 1]))]).toEqual([
        [2, 25],
        [1, 15],
      ]);
      expect(asked).toEqual([]);
    });
  });

  it("looks up each id once per request", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(async () => {
      await cache.getMany([1, 2]);
      await cache.getMany([1, 2]);
      expect(asked).toEqual([[1, 2]]);
    });
  });

  it("only looks up the ids it has not seen yet", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(async () => {
      await cache.getMany([1, 2]);
      expect([...(await cache.getMany([1, 2, 3, 4]))]).toEqual([
        [1, 10],
        [2, 20],
        [3, 30],
        [4, 40],
      ]);
      expect(asked).toEqual([
        [1, 2],
        [3, 4],
      ]);
    });
  });

  it("asks for a repeated id only once", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(async () => {
      expect([...(await cache.getMany([5, 5]))]).toEqual([[5, 50]]);
      expect(asked).toEqual([[5]]);
    });
  });

  it("skips the lookup when asked for nothing", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(async () => {
      expect([...(await cache.getMany([]))]).toEqual([]);
      expect(asked).toEqual([]);
    });
  });

  it("shares one lookup between overlapping concurrent callers", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(async () => {
      const [first, second] = await Promise.all([
        cache.getMany([1, 2]),
        cache.getMany([2, 3]),
      ]);
      expect(first.get(2)).toBe(20);
      expect(second.get(2)).toBe(20);
      expect(asked).toEqual([[1, 2], [3]]);
    });
  });

  it("each request starts with nothing remembered", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(() => cache.getMany([1]));
    await withRequestContext(() => cache.getMany([1]));
    expect(asked).toEqual([[1], [1]]);
  });

  it("invalidate drops what this request remembered", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(async () => {
      await cache.getMany([1]);
      cache.invalidate("write");
      await cache.getMany([1]);
      expect(asked).toEqual([[1], [1]]);
    });
  });

  it("looks up every time outside a request", async () => {
    const { asked, cache } = countingLookup();
    expect([...(await cache.getMany([1]))]).toEqual([[1, 10]]);
    await cache.getMany([1]);
    expect(asked).toEqual([[1], [1]]);
  });

  it("planBatch returns empty missing outside a request when asked for nothing", async () => {
    const { cache } = countingLookup();
    const plan = cache.planBatch([]);
    expect(plan.cached).toBe(true);
    expect([...(await plan.result())]).toEqual([]);
  });

  const primeMissing = (
    plan: ReturnType<ReturnType<typeof countingLookup>["cache"]["planBatch"]>,
    expectedMissing: number[],
    entries: Map<number, number>,
  ) => {
    expect(plan.cached).toBe(false);
    if (!plan.cached) {
      expect(plan.missing).toEqual(expectedMissing);
      plan.prime(entries);
    }
  };

  const expectUnprimedPlan = async (
    { asked, cache }: ReturnType<typeof countingLookup>,
    beforePrime: () => void,
  ) => {
    const plan = cache.planBatch([1]);
    beforePrime();
    primeMissing(plan, [1], new Map([[1, 99]]));
    expect([...(await plan.result())]).toEqual([[1, 99]]);
    expect([...(await cache.getMany([1]))]).toEqual([[1, 10]]);
    expect(asked).toEqual([[1]]);
  };

  it("planBatch keeps answers local outside a request context", async () => {
    const lookup = countingLookup();
    lookup.cache.prime(new Map([[1, 15]]));
    await expectUnprimedPlan(lookup, () => {});
  });

  it("planBatch fetches only missing ids and primes them including cached hits", async () => {
    const { asked, cache } = countingLookup();
    await withRequestContext(async () => {
      await cache.getMany([1]);
      const plan = cache.planBatch([1, 2]);
      primeMissing(plan, [2], new Map([[2, 42]]));
      expect([...(await plan.result())]).toEqual([
        [1, 10],
        [2, 42],
      ]);
      const warm = cache.planBatch([1, 2]);
      expect(warm.cached).toBe(true);
      expect([...(await warm.result())]).toEqual([
        [1, 10],
        [2, 42],
      ]);
      expect(asked).toEqual([[1]]);
    });
  });

  it("planBatch skips priming when invalidated mid-flight", async () => {
    const lookup = countingLookup();
    await withRequestContext(() =>
      expectUnprimedPlan(lookup, () => lookup.cache.invalidate("write")),
    );
  });

  it("a failed lookup is not remembered, so the next read retries", async () => {
    let attempts = 0;
    const cache = requestBatchCache<number>((ids) => {
      attempts++;
      return attempts === 1
        ? Promise.reject(new Error("lookup failed"))
        : Promise.resolve(new Map(ids.map((id) => [id, id])));
    });

    await withRequestContext(async () => {
      await expect(cache.getMany([1])).rejects.toThrow("lookup failed");
      expect([...(await cache.getMany([1]))]).toEqual([[1, 1]]);
      expect(attempts).toBe(2);
    });
  });

  it("throws when the lookup skips an id it was asked for", async () => {
    const cache = requestBatchCache<number>(() =>
      Promise.resolve(new Map([[1, 10]])),
    );
    await withRequestContext(async () => {
      await expect(cache.getMany([1, 2])).rejects.toThrow("Missing map key 2");
    });
  });
});
