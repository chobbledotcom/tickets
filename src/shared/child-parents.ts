// effects: pure
/**
 * Shared walk over a child→parents map.
 *
 * A few places build a map from each child listing to the parent listings that
 * point at it. They then need the children whose parents pass some rule
 * (add-on classification, package folding, …). This is that shared walk.
 */

import type { ChildAllocation } from "#db/attendee-types.ts";
import { mapNotNullish, sumByKey } from "#fp";

/** Collect the child ids whose parent list passes the test. Both the add-on
 * classifier and the package-fold check walk a child→parents map and keep the
 * children whose parents satisfy some rule. */
export const childIdsMatching = <P>(
  parentsByChild: Iterable<readonly [number, P[]]>,
  keep: (parents: P[], childId: number) => boolean,
): Set<number> =>
  new Set(
    mapNotNullish(([childId, parents]: readonly [number, P[]]) =>
      keep(parents, childId) ? childId : null,
    )(parentsByChild),
  );

export const allocatedChildIds = (
  allocations: readonly ChildAllocation[],
  parentIds: ReadonlySet<number>,
): Set<number> =>
  childIdsMatching(
    Map.groupBy(allocations, (allocation) => allocation.childId),
    (parents) =>
      parents.some((allocation) => parentIds.has(allocation.parentId)),
  );

/** The folded quantity each allocated child rides: one child can ride two
 *  bundles, and both shares stay inside their folds. */
export const allocatedQuantityByChildId = (
  allocations: readonly ChildAllocation[],
): Map<number, number> =>
  sumByKey(
    (allocation: ChildAllocation) => allocation.childId,
    (allocation) => allocation.qty,
  )(allocations);
