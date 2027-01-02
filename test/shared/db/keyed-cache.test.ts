import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import {
  createKeyedCache,
  type KeyedCache,
  type KeyedCacheConfig,
} from "#db/keyed-cache.ts";
import { mustReadFromPrimary } from "#db/primary-reads.ts";
import { runWithPublicPageReads } from "#db/public-page-reads.ts";
import { sql } from "#db/sql.ts";
import { makeCounter } from "#shared/counter.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

/** A minimal cached row: a numeric id and a secondary string key. */
type Row = { id: number; key: string };
const row = (id: number): Row => ({ id, key: `k${id}` });

/** A fake backing store plus call counters, so each test can assert exactly how
 * many round-trips the cache made and for which records. */
const makeFetchers = (rows: Row[]) => {
  const store = new Map(rows.map((r) => [r.id, r]));
  const calls = { all: 0, byIds: [] as number[][], byKeys: [] as string[][] };
  const base: Omit<KeyedCacheConfig<Row>, "ttlMs" | "now"> = {
    allPart: () => ({
      reads: [],
      rows: () => {
        calls.all++;
        return Promise.resolve([...store.values()]);
      },
    }),
    fetchByIds: (ids) => {
      calls.byIds.push(ids);
      const wanted = new Set(ids);
      return Promise.resolve(
        [...store.values()].filter((item) => wanted.has(item.id)),
      );
    },
    fetchByKeys: (keys) => {
      calls.byKeys.push(keys);
      const set = new Set(keys);
      return Promise.resolve([...store.values()].filter((r) => set.has(r.key)));
    },
    idOf: (r) => r.id,
    keyOf: (r) => r.key,
  };
  return { base, calls, store };
};

describe("db > keyed-cache", () => {
  let clock: number;
  const now = (): number => clock;
  beforeEach(() => {
    clock = 1000;
  });

  type CacheFixture = {
    cache: KeyedCache<Row>;
    calls: ReturnType<typeof makeFetchers>["calls"];
  };

  const build = (rows: Row[]): CacheFixture => {
    const { base, calls } = makeFetchers(rows);
    return { cache: createKeyedCache({ ...base, now, ttlMs: 1000 }), calls };
  };

  // A "small table" cache that omits the single-row fetchers, so by-id and
  // by-key reads fall back to the whole-set load.
  const buildLite = (rows: Row[]): CacheFixture => {
    const { base, calls } = makeFetchers(rows);
    return {
      cache: createKeyedCache<Row>({
        allPart: base.allPart,
        idOf: base.idOf,
        keyOf: base.keyOf,
        now,
        ttlMs: 1000,
      }),
      calls,
    };
  };

  it("getById uses the batch loader once, then serves from cache", async () => {
    const { cache, calls } = build([row(1), row(2)]);
    expect((await cache.getById(1))?.id).toBe(1);
    expect((await cache.getById(1))?.id).toBe(1);
    expect(calls.byIds).toEqual([[1]]);
  });

  it("getById re-fetches only that record once its entry expires", async () => {
    const { cache, calls } = build([row(1)]);
    await cache.getById(1);
    clock += 1001; // past the TTL
    await cache.getById(1);
    expect(calls.byIds).toEqual([[1], [1]]);
  });

  it("getById returns null for a missing record and does not cache the miss", async () => {
    const { cache, calls } = build([row(1)]);
    expect(await cache.getById(99)).toBeNull();
    expect(await cache.getById(99)).toBeNull();
    expect(calls.byIds).toEqual([[99], [99]]);
  });

  it("getByIds preserves missing and duplicate ids through one batch", async () => {
    const { cache, calls } = build([row(1), row(2)]);
    expect(
      (await cache.getByIds([2, 99, 1, 2])).map((item) => item?.id ?? null),
    ).toEqual([2, null, 1, 2]);
    expect(calls.byIds).toEqual([[2, 99, 1]]);
  });

  it("getByIds keeps a cache hit that expires while misses load", async () => {
    const { base } = makeFetchers([row(1), row(2)]);
    const cache = createKeyedCache({
      ...base,
      fetchByIds: async (ids) => {
        if (ids.includes(2)) clock += 2;
        return base.fetchByIds!(ids);
      },
      now,
      ttlMs: 1000,
    });
    await cache.getById(1);
    clock = 1999;

    expect(
      (await cache.getByIds([1, 2])).map((item) => item?.id ?? null),
    ).toEqual([1, 2]);
  });

  it("getByKey fetches by key, then serves from cache, without loading all", async () => {
    const { cache, calls } = build([row(1), row(2)]);
    expect((await cache.getByKey("k2"))?.id).toBe(2);
    expect((await cache.getByKey("k2"))?.id).toBe(2);
    expect(calls.all).toBe(0);
    expect(calls.byKeys).toEqual([["k2"]]); // one fetch, then cached
  });

  it("getByKey returns null for a missing key", async () => {
    const { cache } = build([row(1)]);
    expect(await cache.getByKey("nope")).toBeNull();
  });

  it("getByKeys batches only the misses and preserves input order", async () => {
    const { cache, calls } = build([row(1), row(2), row(3)]);
    await cache.getByKey("k2"); // warm one entry
    const result = await cache.getByKeys(["k1", "k2", "k3", "missing"]);
    expect(result.map((r) => r?.id ?? null)).toEqual([1, 2, 3, null]);
    // First call fetched k2; the batch then fetches only the uncached keys.
    expect(calls.byKeys).toEqual([["k2"], ["k1", "k3", "missing"]]);
  });

  it("getByKeys makes no query when every key is already cached", async () => {
    const { cache, calls } = build([row(1)]);
    await cache.getByKey("k1");
    const result = await cache.getByKeys(["k1", "k1"]);
    expect(result.map((r) => r?.id)).toEqual([1, 1]);
    expect(calls.byKeys).toEqual([["k1"]]); // only the warming fetch
  });

  it("without fetchById, getById resolves against the whole-set load", async () => {
    const { cache, calls } = buildLite([row(1), row(2)]);
    expect((await cache.getById(2))?.id).toBe(2);
    expect(await cache.getById(99)).toBeNull();
    expect(calls.byIds).toEqual([]); // batch fetcher never used
    expect(calls.all).toBe(1); // one whole-set load, reused for both reads
  });

  it("without fetchByKeys, getByKey/getByKeys resolve against the whole-set load", async () => {
    const { cache, calls } = buildLite([row(1), row(2)]);
    expect((await cache.getByKey("k1"))?.id).toBe(1);
    const many = await cache.getByKeys(["k2", "missing"]);
    expect(many.map((r) => r?.id ?? null)).toEqual([2, null]);
    expect(calls.byKeys).toEqual([]); // batch fetcher never used
  });

  it("getAll loads the whole set once, then serves it within the TTL", async () => {
    const { cache, calls } = build([row(1), row(2)]);
    expect((await cache.getAll()).map((r) => r.id)).toEqual([1, 2]);
    await cache.getAll();
    expect(calls.all).toBe(1);
  });

  it("getAll reloads the whole set once it expires", async () => {
    const { cache, calls } = build([row(1)]);
    await cache.getAll();
    clock += 1001;
    await cache.getAll();
    expect(calls.all).toBe(2);
  });

  it("a whole-set load warms by-id and by-key reads so they need no query", async () => {
    const { cache, calls } = build([row(1), row(2)]);
    await cache.getAll();
    expect((await cache.getById(2))?.id).toBe(2);
    expect((await cache.getByKey("k1"))?.id).toBe(1);
    expect(calls.byIds).toEqual([]);
    expect(calls.byKeys).toEqual([]);
  });

  it("invalidate clears the full snapshot so the next getAll re-fetches", async () => {
    const { cache, calls } = build([row(1)]);
    await cache.getAll();
    cache.invalidate();
    await cache.getAll();
    expect(calls.all).toBe(2);
  });

  it("drops both the public render and shared isolate caches after invalidation", async () => {
    const { base, calls, store } = makeFetchers([row(1)]);
    const cache = createKeyedCache({ ...base, now, ttlMs: 1000 });
    expect(await cache.getAll()).toEqual([row(1)]);
    await runWithPublicPageReads(async () => {
      const [first, second] = await Promise.all([
        cache.getAll(),
        cache.getAll(),
      ]);
      expect(first).toEqual([row(1)]);
      expect(second).toEqual([row(1)]);
      expect(calls.all).toBe(2);
      // single-assignment-ignore: Model deletion in the backing store.
      store.clear();
      cache.invalidate("write");
      expect(await cache.getAll()).toEqual([]);
    });
    expect(await cache.getAll()).toEqual([]);
    expect(calls.all).toBe(4);
  });

  it("invalidate clears single-record entries so the next getById re-fetches", async () => {
    const { cache, calls } = build([row(1)]);
    await cache.getById(1);
    await cache.getById(1); // cached — no second fetch
    cache.invalidate();
    await cache.getById(1); // re-fetched
    expect(calls.byIds).toEqual([[1], [1]]);
  });

  it("invalidate clears secondary-key entries", async () => {
    const { base, store } = makeFetchers([row(1)]);
    const cache = createKeyedCache({ ...base, now, ttlMs: 1000 });
    expect((await cache.getByKey("k1"))?.id).toBe(1);
    store.delete(1);
    cache.invalidate();
    expect(await cache.getByKey("k1")).toBeNull();
  });

  it("refills from primary while replicas catch up after invalidation", async () => {
    const reads: boolean[] = [];
    const cache = createKeyedCache<Row>({
      allPart: () => ({ reads: [], rows: () => Promise.resolve([]) }),
      fetchByIds: (ids) => {
        reads.push(mustReadFromPrimary());
        return Promise.resolve(ids.map(row));
      },
      idOf: (item) => item.id,
      keyOf: (item) => item.key,
      now,
      ttlMs: 1000,
    });

    await cache.getById(1);
    cache.invalidate("write");
    await cache.getById(2);

    expect(reads).toEqual([false, true]);
  });

  it("size reports the number of cached records", async () => {
    const { cache } = build([row(1), row(2)]);
    expect(cache.size()).toBe(0);
    await cache.getById(1);
    expect(cache.size()).toBe(1);
    await cache.getAll();
    expect(cache.size()).toBe(2);
  });

  it("a single-record fetch racing an invalidation is returned but not cached", async () => {
    // A controllable fetch lets us land an invalidate() between the fetch
    // starting and resolving — the in-flight row predates the write, so it must
    // be handed back to this caller but NOT installed into the cache.
    let release!: (r: Row[]) => void;
    const { base } = makeFetchers([]);
    const cache = createKeyedCache<Row>({
      ...base,
      fetchByIds: () =>
        new Promise<Row[]>((r) => {
          release = r;
        }),
      now,
      ttlMs: 1000,
    });

    const inflight = cache.getById(1);
    cache.invalidate(); // lands while the fetch is pending
    release([row(1)]);
    expect((await inflight)?.id).toBe(1); // caller still gets the row
    expect(cache.size()).toBe(0); // but it was not cached
  });

  const deferredAllCache = () => {
    const deferred = Promise.withResolvers<Row[]>();
    const { base } = makeFetchers([]);
    const cache = createKeyedCache<Row>({
      ...base,
      allPart: () => ({
        reads: [],
        rows: () => deferred.promise,
      }),
      now,
      ttlMs: 1000,
    });
    return { cache, deferred };
  };

  it("a whole-set load racing an invalidation is returned but not cached", async () => {
    const { cache, deferred } = deferredAllCache();
    const inflight = cache.getAll();
    cache.invalidate();
    deferred.resolve([row(1)]);
    expect((await inflight).map((r) => r.id)).toEqual([1]); // caller gets the data
    expect(cache.size()).toBe(0); // snapshot was discarded
  });

  it("allPart returns cached rows with no reads when warm", async () => {
    const { cache, calls } = build([row(1), row(2)]);
    await cache.getAll();
    const part = cache.allPart();
    expect(part.reads).toEqual([]);
    expect((await part.rows()).map((r) => r.id)).toEqual([1, 2]);
    expect(calls.all).toBe(1);
  });

  it("allPart reuses an in-flight public page load", async () => {
    const { cache, deferred } = deferredAllCache();
    await runWithPublicPageReads(async () => {
      const first = cache.getAll();
      const part = cache.allPart();
      expect(part.reads).toEqual([]);
      const second = readTestPart(part);
      deferred.resolve([row(1)]);
      expect((await first).map((r) => r.id)).toEqual([1]);
      expect((await second).map((r) => r.id)).toEqual([1]);
    });
  });

  it("allPart racing an invalidation returns rows without caching them", async () => {
    const { cache, deferred } = deferredAllCache();
    const part = cache.allPart();
    cache.invalidate();
    deferred.resolve([row(1)]);
    expect((await part.rows()).map((r) => r.id)).toEqual([1]);
    expect(cache.size()).toBe(0);
  });

  it("allPart attaches needsPrimary after a write invalidation", async () => {
    const { base } = makeFetchers([row(1)]);
    const dummyStatement = sql`SELECT 1`;
    const cache = createKeyedCache<Row>({
      ...base,
      allPart: () => ({
        reads: [
          {
            prime: () => {},
            run: () => Promise.resolve(),
            statement: dummyStatement,
          },
        ],
        rows: () => Promise.resolve([row(1)]),
      }),
      now,
      ttlMs: 1000,
    });

    const before = cache.allPart().reads[0]?.needsPrimary?.();
    cache.invalidate("write");
    const after = cache.allPart().reads[0]?.needsPrimary?.();
    expect(before).toBe(false);
    expect(after).toBe(true);
  });

  it("getByIds and getByKeys return empty without calling getAll when missing is empty", async () => {
    const { cache, calls } = buildLite([row(1)]);
    expect(await cache.getByIds([])).toEqual([]);
    expect(await cache.getByKeys([])).toEqual([]);
    expect(calls.all).toBe(0);
  });

  const stubPart = <V>(value: V, needsPrimary = false) => ({
    reads: [
      {
        needsPrimary: () => needsPrimary,
        prime: () => {},
        run: () => Promise.resolve(),
        statement: sql`SELECT 1`,
      },
    ],
    rows: () => Promise.resolve(value),
  });

  it("onePart checks cache hits, scans allPart without config.onePart, and primes with config.onePart", async () => {
    const small = buildLite([row(1), row(2)]);
    expect(await readTestPart(small.cache.onePart(2))).toEqual(row(2));
    expect(small.calls.all).toBe(1);
    expect(small.cache.onePart(2).reads).toEqual([]);
    expect(await readTestPart(small.cache.onePart(99))).toBeNull();

    const { base } = makeFetchers([row(1)]);
    const cache = createKeyedCache<Row>({
      ...base,
      allPart: () => stubPart([row(1)], true),
      now,
      onePart: (id) => stubPart(id === 1 ? row(1) : null),
      ttlMs: 1000,
    });
    expect(cache.allPart().reads[0]?.needsPrimary?.()).toBe(true);
    expect(await readTestPart(cache.onePart(1))).toEqual(row(1));
    expect(cache.onePart(1).reads).toEqual([]);
    expect(await readTestPart(cache.onePart(99))).toBeNull();
    cache.invalidate("write");
    expect(cache.onePart(1).reads[0]?.needsPrimary?.()).toBe(true);
  });

  it("byQueryPart caches rows when cold and skips its query once getAll is warm", async () => {
    const { cache, calls } = build([row(1), row(2)]);
    const queries = makeCounter();
    const load = () => {
      queries.next();
      return { reads: [], rows: () => Promise.resolve([row(1)]) };
    };
    expect(await readTestPart(cache.byQueryPart(load))).toEqual([row(1)]);
    expect(queries.current()).toBe(1);
    expect((await cache.getById(1))?.id).toBe(1);
    expect(calls.byIds).toEqual([]);
    await cache.getAll();
    expect(await readTestPart(cache.byQueryPart(load))).toEqual([
      row(1),
      row(2),
    ]);
    expect(queries.current()).toBe(1);
  });

  it("byKeysPart serves hits, skips queries when full cache is warm, and primes on miss", async () => {
    const empty = buildLite([row(1)]);
    expect(await readTestPart(empty.cache.byKeysPart([]))).toEqual([]);
    expect(empty.calls.all).toBe(0);

    const small = buildLite([row(1), row(2)]);
    const sample = ["k2", "missing"];
    expect(await readTestPart(small.cache.byKeysPart(sample))).toEqual([
      row(2),
      null,
    ]);
    expect(small.calls.all).toBe(1);
    expect(small.cache.byKeysPart(sample).reads).toEqual([]);

    const { base } = makeFetchers([row(1), row(2)]);
    const queries = makeCounter();
    const cache = createKeyedCache<Row>({
      ...base,
      byKeysPart: (keys) => {
        queries.next();
        expect(keys).toEqual(
          queries.current() === 1 ? ["k1", "missing"] : ["k2"],
        );
        const wanted = new Set(keys);
        return stubPart(
          [row(1), row(2)].filter((item) => wanted.has(item.key)),
        );
      },
      now,
      ttlMs: 1000,
    });
    expect(
      await readTestPart(cache.byKeysPart(["k1", "k1", "missing"])),
    ).toEqual([row(1), row(1), null]);
    expect(queries.current()).toBe(1);
    expect(cache.byKeysPart(["k1"]).reads).toEqual([]);
    cache.invalidate("write");
    expect(cache.byKeysPart(["k2"]).reads[0]?.needsPrimary?.()).toBe(true);
  });

  it("defaults the clock to wall time when none is injected", async () => {
    const { base, calls } = makeFetchers([row(1)]);
    const cache = createKeyedCache<Row>({ ...base, ttlMs: 60_000 });
    await cache.getById(1);
    await cache.getById(1); // well within the TTL on the real clock
    expect(calls.byIds).toEqual([[1]]);
  });
});
