// effects: pure
/**
 * Curried functional utilities for array operations and composition.
 *
 * Several utilities here are thin curried adapters over `@std/collections`.
 * They keep the project's pipe-friendly calling convention and delegate the
 * actual work to the standard library.
 */

import * as collections from "@std/collections";

// Explicit arity overloads let TypeScript thread stage types left-to-right and
// reject mismatched chains at compile time.
/** Compose functions left-to-right (pipe). */
export function pipe<A>(): (a: A) => A;
export function pipe<A, B>(ab: (a: A) => B): (a: A) => B;
export function pipe<A, B, C>(ab: (a: A) => B, bc: (b: B) => C): (a: A) => C;
export function pipe<A, B, C, D>(
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
): (a: A) => D;
export function pipe<A, B, C, D, E>(
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
): (a: A) => E;
export function pipe<A, B, C, D, E, F>(
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
): (a: A) => F;
export function pipe<A, B, C, D, E, F, G>(
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
): (a: A) => G;
export function pipe<A, B, C, D, E, F, G, H>(
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
): (a: A) => H;
export function pipe<A, B, C, D, E, F, G, H, I>(
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
): (a: A) => I;
export function pipe<A, B, C, D, E, F, G, H, I, J>(
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
): (a: A) => J;
export function pipe(
  ...fns: Array<(arg: unknown) => unknown>
): (value: unknown) => unknown {
  return (value: unknown): unknown => fns.reduce((acc, fn) => fn(acc), value);
}

/** Curried filter. */
export const filter =
  <T>(predicate: (item: T) => boolean) =>
  (array: readonly T[]): T[] =>
    array.filter(predicate);

/** Curried map. */
export const map =
  <T, U>(fn: (item: T) => U) =>
  (array: readonly T[]): U[] =>
    array.map(fn);

/** Curried flatMap. */
export const flatMap =
  <T, U>(fn: (item: T) => U[]) =>
  (array: T[]): U[] =>
    array.flatMap(fn);

/** Split an array into [matching, rest] by a predicate. Preserves input order. */
export const partition =
  <T>(predicate: (item: T) => boolean) =>
  (array: T[]): [T[], T[]] =>
    collections.partition(array, predicate);

/** Curried map that drops null/undefined results in one pass. */
export const mapNotNullish =
  <T, U>(fn: (item: T) => U | null | undefined) =>
  (array: Iterable<T>): U[] =>
    collections.mapNotNullish(array, fn);

/** Check items in order and stop at the first reported problem. */
export const firstProblem =
  <T>(check: (item: T) => string | null | Promise<string | null>) =>
  async (items: readonly T[]): Promise<string | null> => {
    for (const item of items) {
      const problem = await check(item);
      if (problem) return problem;
    }
    return null;
  };

/** Curried reduce. */
export const reduce =
  <T, U>(fn: (acc: U, item: T) => U, initial: U) =>
  (array: T[]): U =>
    array.reduce(fn, initial);

/** Non-mutating sort with comparator. */
export const sort =
  <T>(comparator: (a: T, b: T) => number) =>
  (array: T[]): T[] =>
    array.toSorted(comparator);

/** Sort strings in ascending locale order without changing the input. */
export const sortStrings = (array: string[]): string[] =>
  sort((a: string, b: string) => a.localeCompare(b))(array);

/** The numbers, each once, smallest first. */
export const sortedNumbers = (array: readonly number[]): number[] =>
  unique([...array]).toSorted((a: number, b: number) => a - b);

/** Remove duplicates. Keeps first occurrences in order. */
export const unique = <T>(array: T[]): T[] => collections.distinct(array);

/** Remove duplicates by key function. Keeps first occurrences in order. */
export const uniqueBy =
  <T>(fn: (item: T) => unknown) =>
  (array: T[]): T[] =>
    collections.distinctBy(array, fn);

/** Group rows by key into a Map. Keeps first-occurrence and input order. */
export const groupToMap =
  <T, K, V>(keyOf: (row: T) => K, valueFrom: (row: T) => V) =>
  (rows: readonly T[]): Map<K, V[]> =>
    new Map(
      [...Map.groupBy(rows, (row) => keyOf(row))].map(([key, group]) => [
        key,
        group.map((row) => valueFrom(row)),
      ]),
    );

/** Index items by numeric id into a Map. */
export const byId = <T extends { id: number }>(
  items: readonly T[],
): Map<number, T> => new Map(items.map((item) => [item.id, item]));

/** Keep the items a test accepts, then take one thing from each. */
export const keepAndTake =
  <T, R>(
    keep: (item: T) => boolean,
    take: (item: T) => R,
  ): ((items: readonly T[]) => R[]) =>
  (items) =>
    items.filter(keep).map(take);

/** Whether two records hold the same value in every named field. */
export const sameOn =
  <T>(...fields: readonly (keyof T)[]): ((left: T, right: T) => boolean) =>
  (left, right) =>
    fields.every((field) => left[field] === right[field]);

/** A Map holding an empty list for each key, ready to be filled. */
export const emptyListsFor = <Key, Value>(
  keys: readonly Key[],
): Map<Key, Value[]> => new Map(keys.map((key) => [key, []]));

/**
 * Whether two sequences hold the same values, in the same order. It stops at
 * the first difference, so how long it takes says how much matched: never
 * compare secrets with it.
 */
export const sameOrder = <T>(
  left: ArrayLike<T>,
  right: ArrayLike<T>,
): boolean =>
  left.length === right.length &&
  range(0, left.length).every((index) => left[index] === right[index]);

/** Read a map entry that the code has already proved is there. A missing key
 * is a bug. For data that can arrive broken, use `requiredMapValueWithMessage`
 * from `#shared/required-map-value.ts`. */
export const requiredMapValue = <Key, Value>(
  values: ReadonlyMap<Key, Value>,
  key: Key,
): Value => {
  const value = values.get(key);
  if (value === undefined) throw new Error(`Missing map key ${String(key)}`);
  return value;
};

/** Check whether a value is null or undefined. */
export const isNullish = (value: unknown): value is null | undefined =>
  value === null || value === undefined;

export const isNotNullish = <T>(value: T | null | undefined): value is T =>
  !isNullish(value);

/** Ask whether a value is one of a fixed list: `isOneOf(["a", "b"])("a")` is
 * true. Curried, so a list of words becomes one named check. */
export const isOneOf =
  (values: readonly string[]): ((value: string | undefined) => boolean) =>
  (value) =>
    value !== undefined && values.includes(value);

export const compact = <T>(array: (T | null | undefined)[]): T[] =>
  array.filter(isNotNullish);

/**
 * The keys of `all` that no listed item carries. The second argument list is
 * curried so a caller reads "these keys, not covered by that list".
 */
export const notCoveredBy =
  <T, K>(keyOf: (item: T) => K, knowns: readonly T[]) =>
  (all: readonly K[]): K[] => {
    const carried = new Set(knowns.map(keyOf));
    return all.filter((key) => !carried.has(key));
  };

/** Run producers lazily in order and return the first defined value (null counts as a match). */
export const firstMatch = async <T>(
  producers: ReadonlyArray<() => T | undefined | Promise<T | undefined>>,
): Promise<T | undefined> => {
  for (const produce of producers) {
    const value = await produce();
    if (value !== undefined) return value;
  }
  return;
};

/** Compute once on first call and cache forever. */
export const once = <T>(fn: () => T): (() => T) => {
  // single-assignment-ignore: flag tracks first call
  let computed = false;
  // single-assignment-ignore: holds cached value across calls
  let value: T;
  return (): T => {
    if (!computed) {
      value = fn();
      computed = true;
    }
    return value;
  };
};

/** Resettable lazy reference: returns [get, set], where set(null) resets. */
export const lazyRef = <T>(
  fn: () => T,
): [get: () => T, set: (value: T | null) => void] => {
  // single-assignment-ignore: flag tracks cached state
  let computed = false;
  // single-assignment-ignore: holds cached value across calls
  let value: T;
  const get = (): T => {
    if (!computed) {
      value = fn();
      computed = true;
    }
    return value;
  };
  const set = (newValue: T | null): void => {
    if (newValue === null) {
      computed = false;
    } else {
      value = newValue;
      computed = true;
    }
  };
  return [get, set];
};

/** Acquire a resource, run `use`, and release in `finally`. */
export const bracket =
  <R>(acquire: () => R | Promise<R>, release: (r: R) => void | Promise<void>) =>
  async <T>(use: (r: R) => T | Promise<T>): Promise<T> => {
    const resource = await acquire();
    try {
      return await use(resource);
    } finally {
      await release(resource);
    }
  };

/** Narrow an unknown value to string, defaulting to "" when not a string. */
export const asString = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** Join an array of strings into one string. */
export const joinStrings = reduce((acc: string, s: string) => acc + s, "");

/** Curried sum-by-selector over an iterable. */
export const sumOf =
  <T>(selector: (item: T) => number) =>
  (array: Iterable<T>): number =>
    collections.sumOf(array, selector);

/** Sum an array of numbers. */
export const sum = sumOf((n: number) => n);

/** Curried group-and-sum into a Map keyed by `keyOf(item)`. */
export const sumByKey =
  <T, K>(keyOf: (item: T) => K, amountOf: (item: T) => number) =>
  (items: Iterable<T>): Map<K, number> =>
    new Map(
      [...Map.groupBy(items, (item) => keyOf(item))].map(([key, group]) => [
        key,
        sumOf(amountOf)(group),
      ]),
    );

/** Build an object from chosen fields of a source under new keys. Each value
 * keeps the source field's type. */
export const mapFields = <Source, Fields extends Record<string, keyof Source>>(
  source: Source,
  fields: Fields,
): { [Key in keyof Fields]: Source[Fields[Key]] } =>
  Object.fromEntries(
    Object.entries(fields).map(([key, field]) => [key, source[field]]),
  ) as { [Key in keyof Fields]: Source[Fields[Key]] };

/** Return a value unchanged. */
export const identity = <T>(value: T): T => value;

/** Index items by one field and chosen value. Keys keep first-occurrence order,
 * while later matching items replace the stored value. */
export const mapBy =
  <T, Key extends keyof T, V>(key: Key, valueFrom: (item: T) => V) =>
  (items: Iterable<T>): Map<T[Key], V> =>
    new Map(Array.from(items, (item) => [item[key], valueFrom(item)]));

/** Index items by `id` and a chosen value. */
export const mapById = <T extends { id: unknown }, V>(
  valueFrom: (item: T) => V,
): ((items: Iterable<T>) => Map<T["id"], V>) => mapBy("id", valueFrom);

/** Index one field from each item by its `id`. */
export const fieldById =
  <Field extends PropertyKey>(field: Field) =>
  <T extends { id: unknown } & Record<Field, unknown>>(
    items: Iterable<T>,
  ): Map<T["id"], T[Field]> =>
    mapById((item: T) => item[field])(items);

/** Copy `base` with `extra` merged on top. */
export const extendedBy =
  <V>(extra: Record<string, V>) =>
  (base: Record<string, V>): Record<string, V> => ({ ...base, ...extra });

/** Split an array into chunks of `size` (throws when size < 1). */
export const chunk =
  (size: number) =>
  <T>(array: T[]): T[][] =>
    collections.chunk(array, size);

/** Whole numbers from `start` up to (excluding) `end`. */
export const range = (start: number, end: number): number[] =>
  Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);

/** Map over an async function in parallel (`Promise.all`). */
export const mapParallel =
  <T, U>(fn: (item: T) => Promise<U>) =>
  (array: readonly T[]): Promise<U[]> =>
    Promise.all(array.map(fn));

/** Map over an async function one item at a time, preserving order. */
export const mapSequential =
  <T, U>(fn: (item: T) => Promise<U>) =>
  async (items: readonly T[]): Promise<U[]> => {
    const results: U[] = [];
    for (const item of items) {
      // single-assignment-ignore: accumulates sequential async results in O(n)
      results.push(await fn(item));
    }
    return results;
  };

/** Step result for `iterateUntil` and `iterateUntilAsync`. */
export type IterateStep<State, Value> =
  | { done: true; value: Value }
  | { done: false; next: State };

/** Advance `state` with `step` until it returns `{ done: true, value }`. */
export const iterateUntil = <State, Value>(
  initial: State,
  step: (state: State) => IterateStep<State, Value>,
): Value => {
  // single-assignment-ignore: loop state avoids recursive stack growth
  let state = initial;
  for (;;) {
    const result = step(state);
    if (result.done) return result.value;
    state = result.next;
  }
};

/** Async `iterateUntil`: advance `state` until `{ done: true, value }`. */
export const iterateUntilAsync = async <State, Value>(
  initial: State,
  step: (state: State) => Promise<IterateStep<State, Value>>,
): Promise<Value> => {
  // single-assignment-ignore: loop state avoids async recursion stack growth
  let state = initial;
  for (;;) {
    const result = await step(state);
    if (result.done) return result.value;
    state = result.next;
  }
};

/** Collect paginated items in O(n) while `fetchPage` returns a next cursor. */
export const collectPages = async <Cursor, Item>(
  initial: Cursor,
  fetchPage: (
    cursor: Cursor,
  ) => Promise<{ items: readonly Item[]; next: Cursor | null }>,
): Promise<Item[]> => {
  const results: Item[] = [];
  // single-assignment-ignore: pagination cursor advances across pages
  let cursor: Cursor | null = initial;
  while (cursor !== null) {
    const page = await fetchPage(cursor);
    // single-assignment-ignore: appends page items in O(n)
    results.push(...page.items);
    cursor = page.next;
  }
  return results;
};

/** A cache of one whole collection: read it all, drop it, count it. */
export type CollectionCache<T> = {
  getAll: () => Promise<T[]>;
  invalidate: () => void;
  size: () => number;
};

/** TTL cache returned by ttlCache() */
export type TtlCache<K, V> = {
  get: (key: K) => V | undefined;
  set: (key: K, value: V) => void;
  clear: () => void;
  size: () => number;
};

/** Create a TTL cache with an optional entry cap (oldest evicted first). */
export const ttlCache = <K, V>(
  ttlMs: number,
  now: () => number,
  maxEntries?: number,
): TtlCache<K, V> => {
  const cache = new Map<K, { value: V; cachedAt: number }>();
  return {
    clear: (): void => {
      // single-assignment-ignore: clears all entries from cache
      cache.clear();
    },
    get: (key: K): V | undefined => {
      const entry = cache.get(key);
      if (!entry) return;
      if (now() - entry.cachedAt > ttlMs) {
        // single-assignment-ignore: removes expired entry from cache
        cache.delete(key);
        return;
      }
      return entry.value;
    },
    set: (key: K, value: V): void => {
      // Deleting first re-inserts a refreshed key at the newest position, so
      // the Map's first key is always the oldest-stored entry.
      cache.delete(key); // single-assignment-ignore: moves refreshed key to newest position
      if (maxEntries !== undefined && cache.size >= maxEntries) {
        const oldest = cache.keys().next();
        // single-assignment-ignore: removes oldest entry at cap
        if (!oldest.done) cache.delete(oldest.value);
      }
      // single-assignment-ignore: stores cached value with timestamp
      cache.set(key, { cachedAt: now(), value });
    },
    size: (): number => cache.size,
  };
};
