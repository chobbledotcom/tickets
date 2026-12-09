// effects: pure
import { chunk, mapParallel, mapSequential } from "#fp";

/** Max provider refund subrequests in flight at once. */
export const PROVIDER_REFUND_CONCURRENCY = 5;

/** Run one bounded group at a time while each group's work runs together. */
export const mapProviderRequests = async <TItem, TResult>(
  items: readonly TItem[],
  run: (item: TItem) => Promise<TResult>,
): Promise<TResult[]> =>
  (
    await mapSequential(mapParallel(run))(
      chunk(PROVIDER_REFUND_CONCURRENCY)([...items]),
    )
  ).flat();
