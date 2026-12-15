import { collectPages, requiredMapValue } from "#fp";

/**
 * Run `step` on every item, giving each worker one item at a time, so at most
 * one item per worker runs at once. The results keep the items' order.
 */
export const inParallel = async <T, W, R>(
  items: readonly T[],
  workers: readonly W[],
  step: (item: T, index: number, worker: W) => Promise<R>,
): Promise<R[]> => {
  // One shared queue: each worker takes the next item until none are left.
  const queue = items.entries();
  const work = (worker: W): Promise<[number, R][]> =>
    collectPages(queue.next(), async (entry) => {
      if (entry.done) return { items: [], next: null };
      const [index, item] = entry.value;
      const value = await step(item, index, worker);
      return { items: [[index, value]], next: queue.next() };
    });
  const byIndex = new Map((await Promise.all(workers.map(work))).flat());
  return items.map((_, index) => requiredMapValue(byIndex, index));
};
