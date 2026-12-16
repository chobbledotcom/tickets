// effects: pure
/**
 * Duplicate spotting for one pass over a list.
 */

/** Remembers every key it is given. Returns false the first time a key
 * arrives, and true when the same key comes back. A loop can then catch
 * repeats (a name referenced twice, a duplicate ignore-list entry) the
 * moment they appear. It needs no Set of its own. */
export const seenBefore = (): ((key: string) => boolean) => {
  const seen = new Set<string>();
  return (key: string): boolean => {
    if (seen.has(key)) return true;
    // single-assignment-ignore: Tracks seen key for O(1) duplicate detection.
    seen.add(key);
    return false;
  };
};

/** The first item (and its index) whose key already appeared earlier, or
 * null when every key is distinct. */
export const firstDuplicateOrNull = <T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): { index: number; item: T } | null => {
  const isDuplicate = seenBefore();
  for (const [index, item] of items.entries()) {
    if (isDuplicate(keyOf(item))) return { index, item };
  }
  return null;
};
