/**
 * Refills read the primary during the replica catch-up window, so a stale
 * replica result cannot replace data a write just cleared. The generation
 * counter drops a fetch still in flight when an invalidation lands, for the
 * same reason.
 *
 * Never gate a security decision on this cache. Go to the database.
 */

import {
  knownPart,
  type PagePart,
  projectPart,
  readPart,
  withNeedsPrimary,
} from "#db/fill-together.ts";
import { createPrimaryCacheRefill } from "#db/primary-reads.ts";
import { publicPageCache, publicPageValue } from "#db/public-page-reads.ts";
import { lazyRef, ttlCache, unique } from "#fp";
import type { CacheReadPolicy } from "#shared/cache/registry.ts";
import { makeCounter } from "#shared/counter.ts";
import { partitionCached } from "#shared/fp/records.ts";
import { nowMs } from "#shared/now.ts";
import { requestCache } from "#shared/request/cache.ts";

/** Reads over a keyed entity cache. */
export type KeyedCache<T> = CacheReadPolicy & {
  allPart: () => PagePart<T[]>;
  /** Rows by secondary key for a shared batch, priming the cache on miss. */
  byKeysPart: (keys: readonly string[]) => PagePart<(T | null)[]>;
  /** Rows from a custom query part, served from the full cache when warm. */
  byQueryPart: (build: () => PagePart<T[]>) => PagePart<T[]>;
  getAll: () => Promise<T[]>;
  getById: (id: number) => Promise<T | null>;
  getByIds: (ids: number[]) => Promise<(T | null)[]>;
  getByKey: (key: string) => Promise<T | null>;
  getByKeys: (keys: string[]) => Promise<(T | null)[]>;
  /** One cached row by id for a page batch, priming the cache on miss. */
  onePart: (id: number) => PagePart<T | null>;
  /** A cached row by secondary key, without starting a lookup. */
  peekByKey: (key: string) => T | undefined;
  size: () => number;
};

/** How a keyed cache identifies and loads its rows. */
export type KeyedCacheConfig<T> = {
  /** Primary numeric id of a row (listing / group / user id). */
  idOf: (row: T) => number;
  /** Secondary string key of a row (slug_index / username_index). */
  keyOf: (row: T) => string;
  /** Build a page part that loads every row, in display order. */
  allPart: () => PagePart<T[]>;
  /**
   * Load rows by id. Provide it for large tables so id reads fetch and decrypt
   * only those rows. Omit it for small tables, where `getByIds` scans the
   * whole-set load with fewer queries and no extra single-row SQL.
   */
  fetchByIds?: (ids: number[]) => Promise<T[]>;
  /** Optional page-part loader by secondary keys for batching large tables. */
  byKeysPart?: (keys: string[]) => PagePart<T[]>;
  /**
   * Load rows by secondary key in one query (only those that exist). Provide it
   * for large tables. Omit it for small tables, where `getByKeys` scans the
   * whole-set load instead.
   */
  fetchByKeys?: (keys: string[]) => Promise<T[]>;
  /** Optional single-row part for large tables so `onePart` primes the cache. */
  onePart?: (id: number) => PagePart<T | null>;
  /** Entry lifetime in milliseconds. */
  ttlMs: number;
  /** Clock, injectable for tests. */
  now?: () => number;
};

const keyedRows = <T>(
  config: KeyedCacheConfig<T>,
  now: () => number,
  primaryRefill: ReturnType<typeof createPrimaryCacheRefill>,
): Omit<KeyedCache<T>, "getById" | "getByKey" | "needsPrimary"> => {
  const { idOf, keyOf, fetchByIds, fetchByKeys } = config;
  const page = publicPageCache();
  const ttlMs = page ? Number.POSITIVE_INFINITY : config.ttlMs;
  const byId = ttlCache<number, T>(ttlMs, now);
  const byKey = ttlCache<string, T>(ttlMs, now);
  // The ordered whole-list snapshot and when it was loaded. Null until a getAll
  // triggers a full load. Tracked apart from the dictionaries because
  // single-record loads must NOT mark the set complete.
  const [getFull, setFull] = lazyRef<{
    ordered: T[];
    loadedAt: number;
  } | null>(() => null);
  const generation = makeCounter();

  // Index a freshly-loaded row into both dictionaries unless an invalidation
  // raced the fetch (generation moved). A stale row can predate a write, so
  // this returns the row to the caller without caching it.
  const remember = (gen: number, row: T): T => {
    if (gen === generation.current()) {
      byId.put(idOf(row), row);
      byKey.put(keyOf(row), row);
    }
    return row;
  };

  const rememberAll = (gen: number, ordered: T[]) => {
    for (const row of ordered) remember(gen, row);
    setFull({ loadedAt: now(), ordered });
  };

  const refillPart = <Value>(
    part: PagePart<Value>,
    gen: number,
    save: (value: Value) => Value,
  ): PagePart<Value> =>
    projectPart(withNeedsPrimary(part, primaryRefill.needsPrimary), (value) =>
      gen === generation.current() ? save(value) : value,
    );

  const rawAllPart = (gen: number): PagePart<T[]> =>
    refillPart(config.allPart(), gen, (ordered) => {
      rememberAll(gen, ordered);
      return ordered;
    });

  const freshFull = (): T[] | null => {
    const full = getFull();
    return full && now() - full.loadedAt < ttlMs ? full.ordered : null;
  };

  const cachedOr = (build: () => PagePart<T[]>): PagePart<T[]> => {
    const cached = freshFull();
    return cached ? knownPart(cached) : build();
  };

  const allPart = (): PagePart<T[]> =>
    cachedOr(() => {
      const pending = pageRows?.peek();
      return pending !== undefined
        ? { reads: [], rows: () => pending }
        : rawAllPart(generation.current());
    });

  const loadRows = (part: PagePart<T[]>): PagePart<T[]> => {
    const gen = generation.current();
    return refillPart(part, gen, (loaded) => {
      for (const row of loaded) remember(gen, row);
      return loaded;
    });
  };

  const byQueryPart = (build: () => PagePart<T[]>): PagePart<T[]> =>
    cachedOr(() => loadRows(build()));

  const byKeysPart = (keys: readonly string[]): PagePart<(T | null)[]> => {
    const { hits, missing } = partitionCached(unique([...keys]), (key) =>
      byKey.get(key),
    );
    if (missing.length === 0 || freshFull() !== null) {
      return knownPart(keys.map((key) => hits.get(key) ?? null));
    }
    const fetchKeys = config.byKeysPart;
    const source = fetchKeys ? loadRows(fetchKeys(missing)) : allPart();
    return projectPart(source, (loaded) => {
      const fetched = new Map(loaded.map((row) => [keyOf(row), row] as const));
      return keys.map((key) => hits.get(key) ?? fetched.get(key) ?? null);
    });
  };

  const onePart = (id: number): PagePart<T | null> => {
    const hit = byId.get(id);
    if (hit !== undefined) return knownPart(hit);
    const single = config.onePart;
    if (!single) return projectPart(allPart(), () => byId.get(id) ?? null);
    const gen = generation.current();
    return refillPart(single(id), gen, (row) =>
      row === null ? null : remember(gen, row),
    );
  };

  const loadFull = (): Promise<T[]> =>
    readPart(rawAllPart(generation.current()));

  const pageRows = page ? requestCache(loadFull) : null;
  const getAll = () => {
    const cached = freshFull();
    if (cached) return Promise.resolve(cached);
    return pageRows ? pageRows.getAll() : loadFull();
  };

  const resolveMany = async <Key>(
    keys: Key[],
    cache: { get: (key: Key) => T | undefined },
    fetchRows: ((keys: Key[]) => Promise<T[]>) | undefined,
    keyOfRow: (row: T) => Key,
  ): Promise<(T | null)[]> => {
    const { hits: cached, missing } = partitionCached(unique(keys), (key) =>
      cache.get(key),
    );
    const fetchedEntries = async (): Promise<readonly [Key, T][]> => {
      if (missing.length === 0) return [];
      if (!fetchRows) {
        await getAll();
        return [];
      }
      const gen = generation.current();
      const rows = await primaryRefill.fetch(() => fetchRows(missing));
      return rows.map((row) => [keyOfRow(row), remember(gen, row)] as const);
    };
    const loaded = new Map([...cached, ...(await fetchedEntries())]);
    return keys.map((key) => loaded.get(key) ?? cache.get(key) ?? null);
  };

  const getByIds = (ids: number[]): Promise<(T | null)[]> =>
    resolveMany(ids, byId, fetchByIds, idOf);

  // Resolve a batch of secondary keys, fetching only the misses in one query,
  // so a caller never loads more rows than it asked for. Small tables omit
  // fetchByKeys and instead resolve against the whole-set load.
  const getByKeys = (keys: string[]): Promise<(T | null)[]> =>
    resolveMany(keys, byKey, fetchByKeys, keyOf);

  return {
    allPart,
    byKeysPart,
    byQueryPart,
    getAll,
    getByIds,
    getByKeys,
    invalidate: (cause = "manual") => {
      generation.next();
      pageRows?.invalidate(cause);
      byId.invalidate();
      byKey.invalidate();
      setFull(null);
    },
    onePart,
    peekByKey: (key: string) => byKey.get(key),
    size: () => byId.size(),
  };
};

const lookupOne =
  <K, T>(lookup: (keys: K[]) => Promise<(T | null)[]>) =>
  async (key: K): Promise<T | null> =>
    (await lookup([key]))[0] ?? null;

export const createKeyedCache = <T>(
  config: KeyedCacheConfig<T>,
): KeyedCache<T> => {
  const now = config.now ?? nowMs;
  const primaryRefill = createPrimaryCacheRefill(now);
  const rows = publicPageValue(() => keyedRows(config, now, primaryRefill));
  const getByIds = (ids: number[]) => rows.current().getByIds(ids);
  const getByKeys = (keys: string[]) => rows.current().getByKeys(keys);
  return {
    allPart: () => rows.current().allPart(),
    byKeysPart: (keys) => rows.current().byKeysPart(keys),
    byQueryPart: (build) => rows.current().byQueryPart(build),
    getAll: () => rows.current().getAll(),
    getById: lookupOne(getByIds),
    getByIds,
    getByKey: lookupOne(getByKeys),
    getByKeys,
    invalidate: (cause = "manual") => {
      primaryRefill.afterInvalidation(cause === "write");
      rows.clearAll((entry) => entry.invalidate(cause));
    },
    needsPrimary: primaryRefill.needsPrimary,
    onePart: (id: number) => rows.current().onePart(id),
    peekByKey: (key: string) => rows.current().peekByKey(key),
    size: () => rows.current().size(),
  };
};
