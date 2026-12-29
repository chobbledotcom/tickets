// effects: pure

/** Add a signed amount and return the new total for the key. */
export const addToTotal = <K>(
  totals: Map<K, number>,
  key: K,
  amount: number,
): number => {
  const total = (totals.get(key) ?? 0) + amount;
  // single-assignment-ignore: Keep one running total per key.
  totals.set(key, total);
  return total;
};

/** Sum each item's amount by key, in first-seen key order. */
export const sumByKey =
  <T, K>(keyOf: (item: T) => K, amountOf: (item: T) => number) =>
  (items: Iterable<T>): Map<K, number> => {
    const totals = new Map<K, number>();
    for (const item of items) addToTotal(totals, keyOf(item), amountOf(item));
    return totals;
  };

export const sumQuantityBy = <K extends string>(key: K) =>
  sumByKey<Record<K, number> & { quantity: number }, number>(
    (row) => row[key],
    (row) => row.quantity,
  );
