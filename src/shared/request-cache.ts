/**
 * Refills use the primary while replicas catch up, INCLUDING when the next read
 * happens in a request reached through a redirect.
 *
 * {@link requestBatchCache} applies the same idea to batched lookups. It
 * remembers each id looked up in this request, so later batches ask only for
 * unseen ids.
 *
 * Outside a request context every call fetches directly, with no caching.
 */

import { createPrimaryCacheRefill } from "#db/primary-reads.ts";
import { publicPageCache } from "#db/public-page-reads.ts";
import { type CollectionCache, requiredMapValue, unique } from "#fp";
import type {
  CacheInvalidation,
  CacheReadPolicy,
} from "#shared/cache-registry.ts";
import { stateCell } from "#shared/fp-cells.ts";
import { currentRequestStore } from "#shared/request-context.ts";
import { requireValue } from "#shared/required-value.ts";

/** The per-request store: maps each cache's unique key to its cached data. */
type CacheMap = Map<symbol, unknown>;

const cacheMap = (): CacheMap | undefined =>
  publicPageCache() ?? currentRequestStore()?.cache;

export type RequestCollectionCache<T> = CollectionCache<T> &
  CacheReadPolicy & {
    /** Return the current request's cached rows or pending promise, if any. */
    peek: () => T[] | Promise<T[]> | undefined;
    /** Hand this request's cache an answer already read by a batched query, so
     * `getAll` serves it instead of querying. Outside a request there is nowhere
     * to keep it, so the next `getAll` reads for itself. */
    prime: (items: T[]) => void;
  };

/** The slot one cache keeps its data in for the current request, plus the
 * refill and invalidate every cache shares. Outside a request (or in a leaked
 * context that ended — see createScope), `read` and `write` do nothing. Callers
 * then fetch fresh instead of serving a finished request's data. */
const cacheSlot = <S>() => {
  const key = Symbol();
  const primaryRefill = createPrimaryCacheRefill();
  return {
    inScope: (): boolean => cacheMap() !== undefined,
    invalidate: (cause: CacheInvalidation = "manual"): void => {
      primaryRefill.afterInvalidation(cause === "write");
      // single-assignment-ignore: Evicts invalidated slot from request cache.
      cacheMap()?.delete(key);
    },
    primaryRefill,
    read: (): S | undefined => cacheMap()?.get(key) as S | undefined,
    remove: (): void => {
      // single-assignment-ignore: Removes slot entry from request cache.
      cacheMap()?.delete(key);
    },
    write: (value: S): void => {
      // single-assignment-ignore: Stores slot value in request cache.
      cacheMap()?.set(key, value);
    },
  };
};

/** Keep an unobserved promise's rejection from killing the isolate. A cached
 * promise can be handed to nobody — a fire-and-forget prefetch, or a shared
 * batch fetch answering ids this caller never asked for. */
const ignoreUnobserved = (promise: Promise<unknown>): void => {
  promise.catch(() => {
    // An unobserved pending promise needs this handler so an early rejection
    // does not surface as unhandled. A caller that observes the promise still
    // sees the rejection itself.
  });
};

/**
 * Create a per-request collection cache.
 *
 * Same CollectionCache interface as the table caches, but scoped to the
 * current request instead of using a global TTL. This eliminates stale
 * reads across edge isolates — every request starts fresh.
 */
export const requestCache = <T>(
  fetchAll: () => Promise<T[]>,
): RequestCollectionCache<T> => {
  const slot = cacheSlot<T[] | Promise<T[]>>();

  return {
    getAll: async (): Promise<T[]> => {
      if (!slot.inScope()) return slot.primaryRefill.fetch(fetchAll);

      const cached = slot.read();
      if (cached) return cached;

      const { promise, reject, resolve } = Promise.withResolvers<T[]>();
      ignoreUnobserved(promise);
      slot.write(promise);
      try {
        const items = await slot.primaryRefill.fetch(fetchAll);
        // Replace the promise with the resolved array so future
        // reads within this request get the array directly.
        if (slot.read() === promise) slot.write(items);
        resolve(items);
        return items;
      } catch (error) {
        // Drop the entry so the next read fetches fresh — a cached
        // rejection wedges the whole request.
        if (slot.read() === promise) slot.remove();
        reject(error);
        throw error;
      }
    },

    invalidate: slot.invalidate,

    needsPrimary: slot.primaryRefill.needsPrimary,
    peek: slot.read,
    prime: (items: T[]): void => slot.write(items),

    size: (): number => {
      const cached = slot.read();
      return Array.isArray(cached) ? cached.length : 0;
    },
  };
};

/** A lookup that answers a whole batch of ids in one go. */
export type BatchLookup<T> = (ids: number[]) => Promise<Map<number, T>>;

/** A planned batch lookup that integrates with {@link readPage}. */
export type BatchCachePlan<T> =
  | {
      readonly cached: true;
      readonly result: () => Promise<Map<number, T>>;
    }
  | {
      readonly cached: false;
      readonly missing: number[];
      readonly prime: (entries: Map<number, T>) => void;
      readonly result: () => Promise<Map<number, T>>;
    };

/** A per-request memo for lookups that arrive in batches. */
interface RequestBatchCache<T> extends CacheReadPolicy {
  /** The value for every id asked for. Only the ids this request has not
   * looked up yet reach `fetchMany`. */
  getMany: (ids: readonly number[]) => Promise<Map<number, T>>;
  /** Plan a batch lookup against this request's cache so it can join readPage. */
  planBatch: (ids: readonly number[]) => BatchCachePlan<T>;
  /** Remember answers already read by a shared query. */
  prime: (entries: ReadonlyMap<number, T>) => void;
}

/**
 * Create a per-request memo for a batch lookup.
 *
 * `fetchMany` must answer for every id it is given. A missing id is a loader
 * bug, not an empty result, so it throws instead of caching a hole.
 *
 * Page rendering asks the same loaders for overlapping id sets repeatedly:
 * groups for two listings, then fourteen, then the same fourteen again.
 * Whole-set caching misses whenever the set differs. Remembering ids one at a
 * time turns repeats into one query for ids not yet fetched.
 */
export const requestBatchCache = <T>(
  fetchMany: BatchLookup<T>,
): RequestBatchCache<T> => {
  const slot = cacheSlot<Map<number, Promise<T>>>();

  /** This request's remembered ids, or undefined outside a request. */
  const remembered = (): Map<number, Promise<T>> | undefined => {
    if (!slot.inScope()) return;
    const existing = slot.read();
    if (existing) return existing;
    const fresh = new Map<number, Promise<T>>();
    slot.write(fresh);
    return fresh;
  };

  const rememberMissing = (
    values: Map<number, Promise<T>>,
    missing: number[],
    answerFor: (id: number) => Promise<T>,
  ): void => {
    for (const id of missing) {
      const value = answerFor(id);
      // A failed fetch must not stay remembered, or it wedges the rest of the
      // request. This also observes the rejection. One shared fetch answers
      // several ids. Without this handler, a caller reading only a subset
      // leaves other rejections unobserved and kills the isolate.
      value.catch(() => {
        // single-assignment-ignore: Removes rejected fetch from batch cache.
        if (values.get(id) === value) values.delete(id);
      });
      // single-assignment-ignore: Stores in-flight promise in batch cache.
      values.set(id, value);
    }
  };

  const collectEntries = async (
    wanted: number[],
    valueFor: (id: number) => Promise<T>,
  ): Promise<Map<number, T>> =>
    new Map(
      await Promise.all(
        wanted.map(
          async (id): Promise<[number, T]> => [id, await valueFor(id)],
        ),
      ),
    );

  const lookupState = (ids: readonly number[]) => ({
    values: remembered(),
    wanted: unique([...ids]),
  });

  return {
    getMany: async (ids) => {
      const { values, wanted } = lookupState(ids);
      if (!values) return slot.primaryRefill.fetch(() => fetchMany(wanted));

      const missing = wanted.filter((id) => !values.has(id));
      if (missing.length > 0) {
        const fetched = slot.primaryRefill.fetch(() => fetchMany(missing));
        rememberMissing(values, missing, async (id) =>
          requiredMapValue(await fetched, id),
        );
      }
      return collectEntries(wanted, (id) => requiredMapValue(values, id));
    },

    invalidate: slot.invalidate,
    needsPrimary: slot.primaryRefill.needsPrimary,
    planBatch: (ids) => {
      const { values, wanted } = lookupState(ids);
      const missing = wanted.filter((id) => !values?.has(id));
      if (missing.length === 0) {
        return {
          cached: true,
          result: () =>
            values
              ? collectEntries(wanted, (id) => requiredMapValue(values, id))
              : Promise.resolve(new Map()),
        };
      }
      const missingSet = new Set(missing);
      const loaded = stateCell<Map<number, T> | null>(null);
      return {
        cached: false,
        missing,
        prime: (entries) => {
          loaded.write(entries);
          if (values && slot.read() === values) {
            for (const id of missing) {
              // single-assignment-ignore: Stores batched entry in request cache.
              values.set(id, Promise.resolve(requiredMapValue(entries, id)));
            }
          }
        },
        result: async () => {
          const batch = requireValue(
            loaded.get(),
            "Batch read went unanswered",
          );
          if (!values) return batch;
          return collectEntries(wanted, (id) =>
            missingSet.has(id)
              ? Promise.resolve(requiredMapValue(batch, id))
              : requiredMapValue(values, id),
          );
        },
      };
    },
    prime: (entries) => {
      const values = remembered();
      if (!values) return;
      for (const [id, entry] of entries) {
        // single-assignment-ignore: Stores primed entry in batch cache.
        values.set(id, Promise.resolve(entry));
      }
    },
  };
};
