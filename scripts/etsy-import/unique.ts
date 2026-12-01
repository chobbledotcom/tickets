/** Index items by one key. A repeated key is a conflict that names itself. */
export const indexUnique = <T, K>(
  items: readonly T[],
  key: (item: T) => K,
  conflict: (previous: T, next: T) => string,
): Map<K, T> => {
  const index = new Map<K, T>();
  for (const item of items) {
    const itemKey = key(item);
    const previous = index.get(itemKey);
    if (previous !== undefined) throw new Error(conflict(previous, item));
    // single-assignment-ignore: The index records one item per key.
    index.set(itemKey, item);
  }
  return index;
};
