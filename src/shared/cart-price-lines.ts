// effects: pure
import { sortBy } from "@std/collections/sort-by";
import { addToTotal } from "#fp";
import { itemAt } from "#shared/required-value.ts";

/** Keep cart lines separate, even when they sell the same listing. */
export const groupCartPrices = <Unit extends { itemIndex: number }, Row>(
  lineCount: number,
  units: readonly Unit[],
  priceOf: (unit: Unit, index: number) => number,
  rowAtPrice: (itemIndex: number, price: number, quantity: number) => Row,
): Row[] => {
  const counts = Array.from(
    { length: lineCount },
    () => new Map<number, number>(),
  );
  for (const [index, unit] of units.entries()) {
    const byPrice = itemAt(counts, unit.itemIndex, "Missing cart line");
    addToTotal(byPrice, priceOf(unit, index), 1);
  }
  return counts.flatMap((byPrice, itemIndex) =>
    sortBy(byPrice, ([price]) => price, { order: "desc" }).map(
      ([price, quantity]) => rowAtPrice(itemIndex, price, quantity),
    ),
  );
};
