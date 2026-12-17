// effects: pure
/**
 * Duplicate spotting for one pass over a list.
 */

/** Remembers every key it is given. Returns false the first time a key
 * arrives, and true when the same key comes back. A loop can then catch
 * repeats (a name referenced twice, a duplicate ignore-list entry) the
 * moment they appear. It needs no Set of its own. */
export const seenBefore = <Key = string>(): ((key: Key) => boolean) => {
  const seen = new Set<Key>();
  return (key: Key): boolean => {
    if (seen.has(key)) return true;
    // single-assignment-ignore: Tracks seen key for O(1) duplicate detection.
    seen.add(key);
    return false;
  };
};

/** The first item (along with its first matching item and index) whose key
 * already appeared earlier, or null when every key is distinct. */
export const firstDuplicateOrNull = <T, Key = string>(
  items: readonly T[],
  keyOf: (item: T) => Key,
): { first: T; index: number; item: T } | null => {
  const seen = new Map<Key, { readonly value: T }>();
  for (const [index, item] of items.entries()) {
    const key = keyOf(item);
    const existing = seen.get(key);
    if (existing !== undefined) {
      return { first: existing.value, index, item };
    }
    // single-assignment-ignore: Tracks first item per key for O(1) duplicate detection.
    seen.set(key, { value: item });
  }
  return null;
};
