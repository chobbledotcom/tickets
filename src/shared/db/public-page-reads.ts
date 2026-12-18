// effects: pure
import { lazyRef } from "#fp";
import { createScope, type PromiseTask } from "#shared/request-scoped.ts";

const pageReads = createScope<Map<symbol, unknown>>();

/** Keep public reads on the primary with fresh caches for each request. */
export const runWithPublicPageReads = <T>(work: PromiseTask<T>): Promise<T> =>
  pageReads.run(new Map(), work);

/** Request caches use this map instead of entries from before the probe. */
export const publicPageCache = (): Map<symbol, unknown> | undefined =>
  pageReads.current();

type PublicPageValue<T extends object> = {
  /** Apply a reset to the shared isolate value and the active render value. */
  clearAll: (reset: (value: T) => void) => void;
  /** Read the current render's value, or the shared isolate value. */
  current: () => T;
};

/** One instance per public render, or one shared instance for ordinary reads. */
export const publicPageValue = <T extends object>(
  create: () => T,
): PublicPageValue<T> => {
  const [getShared, setShared] = lazyRef<T | null>(() => null);
  const key = Symbol();
  const shared = (): T => {
    const existing = getShared();
    if (existing !== null) return existing;
    const fresh = create();
    setShared(fresh);
    return fresh;
  };
  return {
    clearAll: (reset) => {
      const existing = getShared();
      if (existing !== null) reset(existing);
      const saved = publicPageCache()?.get(key) as T | undefined;
      if (saved !== undefined) reset(saved);
    },
    current: () => {
      const cache = publicPageCache();
      if (!cache) return shared();
      const saved = cache.get(key) as T | undefined;
      if (saved !== undefined) return saved;
      const fresh = create();
      // single-assignment-ignore: keep one instance per render
      cache.set(key, fresh);
      return fresh;
    },
  };
};

/** A resettable cache that observes the same render boundary. */
export const publicPageRef = <T>(create: () => T) => {
  const ref = publicPageValue(() => lazyRef(create));
  return [
    () => ref.current()[0](),
    (value: T | null) => ref.current()[1](value),
    () => ref.clearAll(([, set]) => set(null)),
  ] as const;
};
