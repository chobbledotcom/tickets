// effects: pure
import { lazyRef, once } from "#fp";
import { createScope, type PromiseTask } from "#shared/request-scoped.ts";

const pageReads = createScope<Map<symbol, unknown>>();

/** Start with empty caches after the primary revision probe. */
export const runWithPublicPageReads = <T>(work: PromiseTask<T>): Promise<T> =>
  pageReads.run(new Map(), work);

/** Request caches use this map instead of entries from before the probe. */
export const publicPageCache = (): Map<symbol, unknown> | undefined =>
  pageReads.current();

/** One instance per public render, or one shared instance for ordinary reads. */
export const publicPageValue = <T extends object>(
  create: () => T,
): (() => T) => {
  const shared = once(create);
  const key = Symbol();
  return () => {
    const cache = publicPageCache();
    if (!cache) return shared();
    const saved = cache.get(key) as T | undefined;
    if (saved !== undefined) return saved;
    const fresh = create();
    // single-assignment-ignore: keep one instance per render
    cache.set(key, fresh);
    return fresh;
  };
};

/** A resettable cache that observes the same render boundary. */
export const publicPageRef = <T>(create: () => T) => {
  const ref = publicPageValue(() => lazyRef(create));
  return [() => ref()[0](), (value: T | null) => ref()[1](value)] as const;
};
