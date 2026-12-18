// effects: pure

const mapAdder =
  <Value>(zero: Value, add: (left: Value, right: Value) => Value) =>
  <K>(totals: Map<K, Value>, key: K, amount: Value): Value => {
    const total = add(totals.get(key) ?? zero, amount);
    // single-assignment-ignore: Keep one running total per key.
    totals.set(key, total);
    return total;
  };

/** Add a signed amount and return the new total for the key. */
export const addToTotal = mapAdder(0, (left, right) => left + right);

/** Add a signed BigInt amount and return the new total for the key. */
export const addToBigIntTotal = mapAdder(0n, (left, right) => left + right);

/** Sum each item's amount by key, in first-seen key order. */
export const sumByKey =
  <T, K>(keyOf: (item: T) => K, amountOf: (item: T) => number) =>
  (items: Iterable<T>): Map<K, number> => {
    const totals = new Map<K, number>();
    for (const item of items) addToTotal(totals, keyOf(item), amountOf(item));
    return totals;
  };
