// effects: pure
import { iterateUntil, partition, requiredMapValue, sumOf } from "#fp";
import { mapWithState, unfold } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";
/** The exact combined capacity of one parent's required children.
 *
 *  Every parent ticket takes one place in each capped group the parent
 *  belongs to. Its one required child line takes one place in each capped
 *  group that child belongs to. The answer is how many whole parent tickets
 *  the children can serve together on one date. Pure data-in, data-out, so
 *  every rule is testable without the site. */

/** One child's part in a parent's combined capacity: the child's group ids
 *  and the child's own per-listing ceiling. */
export type ChildCapacityPart = {
  groupIds: readonly number[];
  ownMax: number;
};

/** The capacity parts of one parent's required children: each child's groups
 *  read from one listing-to-groups lookup, each child's units from its own
 *  source. */
export const childCapacityPartsFor = <Child>(
  groupIdsByListingId: ReadonlyMap<number, readonly number[]>,
  children: readonly Child[],
  idOf: (child: Child) => number,
  ownMaxOf: (child: Child) => number,
): ChildCapacityPart[] =>
  children.map((child) => ({
    groupIds: groupIdsByListingId.get(idOf(child)) ?? [],
    ownMax: ownMaxOf(child),
  }));

/** One capped child as the feasibility search reads it: the child's own
 *  ceiling and the pools it draws from. */
type CappedChild = { ownMax: number; pools: number[] };

/** The distinct pools a set of capped children draws from. */
const poolIdsFor = (capped: readonly CappedChild[]): number[] => [
  ...new Set(capped.flatMap((child) => child.pools)),
];

/** The pools' places left at quantity `t`: the parent's tickets take theirs
 *  only from the pools the parent itself belongs to. */
const residualByPool = (
  pools: readonly number[],
  remainingOf: (groupId: number) => number,
  parentGroupIds: ReadonlySet<number>,
  t: number,
): Map<number, number> =>
  new Map(
    pools.map((groupId) => [
      groupId,
      remainingOf(groupId) - (parentGroupIds.has(groupId) ? t : 0),
    ]),
  );

/** Read an in-bounds entry from a flow or search array. */
const valueAt = <T>(items: readonly T[], index: number): T =>
  requireValue(items[index], `Missing capacity-fit entry at ${index}`);

/** Read one directed edge capacity in the residual graph. */
const edgeCapacity = (
  capacity: readonly (readonly number[])[],
  from: number,
  to: number,
): number => valueAt(valueAt(capacity, from), to);

/** Update one directed edge capacity in place by `delta`. */
const adjustEdge = (
  capacity: number[][],
  from: number,
  to: number,
  delta: number,
): void => {
  const row = valueAt(capacity, from);
  // single-assignment-ignore: Updates residual edge capacity in place.
  row[to] = valueAt(row, to) + delta;
};

/** The largest flow from the children to the pools. Each child sends at
 *  most its own ceiling, and each pool receives at most its residual.
 *
 *  A child's real unit takes one place in EVERY pool the child belongs to.
 *  A flow unit reaches only one pool. The flow can therefore answer higher
 *  than the truth, never lower: any real split is a flow. The search uses
 *  the flow as a cheap reject only, never as the answer. */
const childFlowBound = (
  children: readonly CappedChild[],
  poolIds: readonly number[],
  residual: ReadonlyMap<number, number>,
  need: number,
): number => {
  // Node ids: 0 the source, then the children, then the pools, then the
  // sink. Edge capacity holds what one unit can still cross.
  const poolNode = new Map(
    poolIds.map((groupId, index) => [groupId, children.length + 1 + index]),
  );
  const sink = children.length + 1 + poolIds.length;
  const capacity: number[][] = Array.from({ length: sink + 1 }, () =>
    Array.from({ length: sink + 1 }, () => 0),
  );
  const sourceRow = valueAt(capacity, 0);
  for (const [index, child] of children.entries()) {
    // single-assignment-ignore: Sets initial source-to-child residual edge capacity.
    sourceRow[index + 1] = child.ownMax;
    const childRow = valueAt(capacity, index + 1);
    for (const groupId of child.pools) {
      // single-assignment-ignore: Sets initial child-to-pool residual edge capacity.
      childRow[requiredMapValue(poolNode, groupId)] = need;
    }
  }
  for (const groupId of poolIds) {
    // single-assignment-ignore: Sets initial pool-to-sink residual edge capacity.
    valueAt(capacity, requiredMapValue(poolNode, groupId))[sink] =
      requiredMapValue(residual, groupId);
  }
  // Edmonds-Karp: augment along breadth-first paths until the sink is cut
  // off. The graph has a handful of nodes, so the bound never bites.
  return iterateUntil(0, (flow) => {
    const where = breadthFirstPath(capacity, sink);
    if (where[sink] === -1) return { done: true, value: flow };
    const nextFlow = flow + augmentAlongPath(capacity, where, sink);
    return nextFlow >= need
      ? { done: true, value: nextFlow }
      : { done: false, next: nextFlow };
  });
};

/** The parents of a breadth-first path from the source to each reachable
 *  node. -1 marks the nodes the path never reaches. */
const breadthFirstPath = (
  capacity: readonly (readonly number[])[],
  sink: number,
): number[] => {
  const where: number[] = Array.from({ length: sink + 1 }, () => -1);
  // single-assignment-ignore: Marks BFS source node as visited.
  where[0] = 0;
  const queue: number[] = [0];
  // single-assignment-ignore: Advances BFS queue head index in place.
  for (let head = 0; head < queue.length && where[sink] === -1; head++) {
    const from = valueAt(queue, head);
    // single-assignment-ignore: Scans candidate BFS neighbor node indices.
    for (let to = 1; to <= sink; to++) {
      if (where[to] !== -1 || edgeCapacity(capacity, from, to) <= 0) continue;
      // single-assignment-ignore: Records BFS parent pointer for node.
      where[to] = from;
      // single-assignment-ignore: Enqueues newly discovered BFS graph node.
      queue.push(to);
    }
  }
  return where;
};

/** Carry the found path's largest possible flow from the sink back to the
 *  source, updating both directions of every edge, and answer the amount
 *  carried. */
const augmentAlongPath = (
  capacity: number[][],
  where: readonly number[],
  sink: number,
): number => {
  // Walk the path once, collecting its edges, then carry the bottleneck
  // across each of them.
  const edges = unfold<number, [number, number]>(sink, (node) => {
    if (node === 0) return null;
    const from = valueAt(where, node);
    return { next: from, value: [from, node] };
  });
  const bottleneck = Math.min(
    ...edges.map(([from, node]) => edgeCapacity(capacity, from, node)),
  );
  for (const [from, node] of edges) {
    adjustEdge(capacity, from, node, -bottleneck);
    adjustEdge(capacity, node, from, bottleneck);
  }
  return bottleneck;
};

/** The largest count the child can place here: its own ceiling, the lines
 *  still owed, and the tightest of its pools' free places. */
const roomForChild = (
  child: CappedChild,
  left: number,
  remaining: ReadonlyMap<number, number>,
): number =>
  Math.min(
    child.ownMax,
    left,
    ...child.pools.map((groupId) => requiredMapValue(remaining, groupId)),
  );

/** Whether the children from `index` on can place `left` more lines. The
 *  children walk largest-ceiling first, and the running per-pool spend sits
 *  in `remaining`. `suffix[i]` holds the total ceiling of the children from
 *  `i` on. The floor bound keeps every call's `left` within it, so no call
 *  can owe the tail more than it holds.
 *
 *  `memo` remembers each state's answer, keyed by the child index, the lines
 *  still owed, and every pool's free places. Many include/exclude paths meet
 *  in the same state, so the walk visits each state once. An unbounded
 *  catalogue of same-pool children can otherwise retry millions of paths
 *  for one midpoint. */
const placeFrom = (
  order: readonly CappedChild[],
  suffix: readonly number[],
  index: number,
  left: number,
  remaining: Map<number, number>,
  memo: Map<string, boolean>,
): boolean => {
  // The caller's floor bound keeps `left` within the tail's total ceiling.
  // The walk therefore lands on an exact zero and never runs past the last
  // child with lines still owed.
  if (left <= 0) return true;
  const child = valueAt(order, index);
  const room = roomForChild(child, left, remaining);
  // The children after this one can carry at most suffix[index + 1] lines,
  // so this child never sits out more than that.
  const floor = Math.max(0, left - valueAt(suffix, index + 1));
  // Map keys keep their insertion order, so the joined levels name the state.
  const key = `${index}:${left}:${[...remaining.values()].join(",")}`;
  const seen = memo.get(key);
  if (seen !== undefined) return seen;
  const fits = iterateUntil(room, (units) => {
    if (units < floor) return { done: true, value: false };
    spendAcrossPools(remaining, child.pools, -units);
    // recursion-ignore: memoized backtracking bounded by capped children
    const placed = placeFrom(
      order,
      suffix,
      index + 1,
      left - units,
      remaining,
      memo,
    );
    spendAcrossPools(remaining, child.pools, units);
    return placed
      ? { done: true, value: true }
      : { done: false, next: units - 1 };
  });
  // single-assignment-ignore: Caches backtracking DP state for memoization.
  memo.set(key, fits);
  return fits;
};

/** Move `units` of one child's lines across one pool, in place. The map
 *  carries an entry for every pool the search's children draw from, so the
 *  read cannot miss. */
const spendAcrossPool = (
  remaining: Map<number, number>,
  groupId: number,
  units: number,
): void => {
  // single-assignment-ignore: Updates backtracking pool level in place.
  remaining.set(groupId, requiredMapValue(remaining, groupId) + units);
};

/** Move `units` of one child's lines across every pool the child draws
 * from, in place. */
const spendAcrossPools = (
  remaining: Map<number, number>,
  pools: readonly number[],
  units: number,
): void => {
  for (const groupId of pools) {
    spendAcrossPool(remaining, groupId, units);
  }
};

/** Whether `need` child lines fit in the pools. The search walks the
 *  children largest-ceiling first, and never tries a count the children
 *  after it cannot finish.
 *
 *  Feasibility is monotone in `need`: if `need` lines fit, fewer fit too.
 *  The caller therefore binary-searches the largest servable quantity
 *  instead of walking every count down. */
const childLinesFit = (
  children: readonly CappedChild[],
  residual: ReadonlyMap<number, number>,
  need: number,
): boolean => {
  if (need <= 0) return true;
  // A flow smaller than the need proves no split can serve it, without
  // enumerating one.
  if (childFlowBound(children, poolIdsFor(children), residual, need) < need) {
    return false;
  }
  const order = children.toSorted((a, b) => b.ownMax - a.ownMax);
  const running = mapWithState(order.toReversed(), 0, (total, child) => {
    const nextTotal = total + child.ownMax;
    return [nextTotal, nextTotal] as const;
  });
  const suffix = [...running.toReversed(), 0];
  // One memo per check: the residual is this check's alone.
  return placeFrom(order, suffix, 0, need, new Map(residual), new Map());
};

/** Whether one parent's stored minimum already refuses a date: fewer places
 *  left than the minimum, or required children that together cannot serve
 *  it. An owner can raise the minimum after a booking, so this re-reads the
 *  stored facts the same way the submit fold does. */
export const minimumUnservable = (
  ownRemaining: number,
  minQuantity: number,
  parentGroupIds: readonly number[],
  childParts: readonly ChildCapacityPart[],
  spanRemaining: ReadonlyMap<number, number>,
): boolean => {
  if (ownRemaining < minQuantity) return true;
  if (childParts.length === 0) return false;
  const combined = combinedChildCapacityForParent(
    parentGroupIds,
    childParts,
    spanRemaining,
  );
  return combined < minQuantity;
};

/** The parent tickets a parent's children can serve together — the exact
 *  optimum, not a bound.
 *
 *  The candidate quantity never exceeds the parent's own maximum nor the
 *  children's total ceiling. Feasibility is monotone in the quantity, so a
 *  binary search answers in a handful of checks. One child unit takes one
 *  place in EVERY pool the child belongs to. The flow bound therefore only
 *  rejects, and the exact search decides. The two helpers below document
 *  both halves. */
export const combinedChildCapacityForParent = (
  parentGroupIds: readonly number[],
  children: readonly ChildCapacityPart[],
  remainingByGroupId: ReadonlyMap<number, number>,
): number => {
  // A child draws from every capped group it belongs to — the pools it
  // shares with the parent AND the pools only the children sit in. Two
  // required children drawing one child-only pool contend for it even
  // though the parent never touches it. A child in no capped group binds
  // nothing here: its own ceiling is the whole story.
  const classified = children.map((child) => ({
    ownMax: child.ownMax,
    pools: child.groupIds.filter((groupId) => remainingByGroupId.has(groupId)),
  }));
  const [uncapped, withPools] = partition(
    (child: CappedChild) => child.pools.length === 0,
  )(classified);
  const free = sumOf((child: CappedChild) => child.ownMax)(uncapped);
  const capped = withPools.filter((child) => child.ownMax > 0);
  if (capped.length === 0) return free;
  const remainingOf = (groupId: number): number =>
    requiredMapValue(remainingByGroupId, groupId);
  const ownTotal = free + sumOf((child: CappedChild) => child.ownMax)(capped);
  const poolIds = poolIdsFor(capped);
  const parentGroupSet = new Set(parentGroupIds);
  const parentLedgerPools = poolIds.filter((groupId) =>
    parentGroupSet.has(groupId),
  );
  // The largest quantity that can serve. Monotone feasibility turns the
  // walk down from the ceiling into a binary search over [0, ceiling].
  const ceiling = Math.min(
    ownTotal,
    Math.min(...parentLedgerPools.map(remainingOf)),
  );
  return iterateUntil({ high: ceiling, low: 0 }, ({ high, low }) => {
    if (low >= high) return { done: true, value: low };
    const mid = Math.ceil((low + high + 1) / 2);
    return childLinesFit(
      capped,
      residualByPool(poolIds, remainingOf, parentGroupSet, mid),
      mid - free,
    )
      ? { done: false, next: { high, low: mid } }
      : { done: false, next: { high: mid - 1, low } };
  });
};
