// effects: pure
/** Parent-link tree primitives shared by categories, site pages, and stock
 *  locations. They cover an ancestor walk that stops at a cycle, a cycle
 *  check for a planned move, a depth-first order, and a subtree reader. */

import { groupToMap, iterateUntil } from "#fp";
import { reachableFrom } from "#shared/graph.ts";

/** The stored parent of each node. `null` or `undefined` gives a root or a
 *  node the map does not hold. */
export type ParentLinks<Node> = ReadonlyMap<Node, Node | null | undefined>;

/** The ancestors of `id`, root-first and excluding `id` itself. The walk
 *  stops at the first repeated node, so a cyclic chain ends instead of
 *  looping. `cyclic` reports that the walk met a repeat. */
export const ancestorWalk = <Node>(
  parentLinks: ParentLinks<Node>,
  id: Node,
): { readonly ancestors: Node[]; readonly cyclic: boolean } => {
  const seen = new Set<Node>();
  const finish = (cyclic: boolean) => ({
    ancestors: [...seen].toReversed(),
    cyclic,
  });
  return iterateUntil<Node | null, { ancestors: Node[]; cyclic: boolean }>(
    parentLinks.get(id) ?? null,
    (current) => {
      if (current === null) return { done: true, value: finish(false) };
      if (seen.has(current)) return { done: true, value: finish(true) };
      // single-assignment-ignore: records visited ancestors in O(1)
      seen.add(current);
      return { done: false, next: parentLinks.get(current) ?? null };
    },
  );
};

/** Whether placing `id` under `parentId` can make a cycle: it does when
 *  `parentId` is `id` itself, a repeat closes the chain, or `id` already
 *  sits above `parentId`. */
export const wouldCycle = <Node>(
  parentLinks: ParentLinks<Node>,
  move: { readonly id: Node; readonly parentId: Node },
): boolean => {
  const { ancestors, cyclic } = ancestorWalk(parentLinks, move.parentId);
  return cyclic || move.id === move.parentId || ancestors.includes(move.id);
};

/** A children-by-parent map of ids from rows, dropping the null parent key. */
export const childrenByIds = <Item>(
  items: readonly Item[],
  parentOf: (item: Item) => number | null,
  idOf: (item: Item) => number,
): Map<number, number[]> =>
  new Map(
    withoutNullKeys([
      ...groupToMap<Item, number | null, number>(parentOf, idOf)(items),
    ]),
  );

/** Drop the null-keyed entries of a parent map. Keep only real parents. */
export const withoutNullKeys = <K extends number, V>(
  entries: readonly (readonly [K | null, V])[],
): [K, V][] =>
  entries.flatMap(([key, value]): [K, V][] =>
    key === null ? [] : [[key, value]],
  );

/** Every node below `rootId`, at any depth, excluding `rootId` itself. A
 *  cycle-safe breadth-first walk over `childrenByParent`. */
export const subtreeIds = <Node>(
  childrenByParent: ReadonlyMap<Node, readonly Node[]>,
  rootId: Node,
): ReadonlySet<Node> =>
  reachableFrom(rootId, (id) => childrenByParent.get(id) ?? []);

/** Every node in depth-first order with its depth. `roots` gives the top
 *  level. `childrenOf` gives the ordered children of each node. */
export const depthFirst = <Node>(
  roots: readonly Node[],
  childrenOf: (node: Node) => readonly Node[],
): readonly { readonly node: Node; readonly depth: number }[] => {
  const result: { node: Node; depth: number }[] = [];
  const stack = roots.map((node) => ({ depth: 0, node })).toReversed();
  return iterateUntil<void, readonly { node: Node; depth: number }[]>(
    undefined,
    () => {
      // single-assignment-ignore: pops the next tree entry in O(1)
      const item = stack.pop();
      if (item === undefined) return { done: true, value: result };
      // single-assignment-ignore: appends depth-first entries in O(n)
      result.push(item);
      // single-assignment-ignore: pushes reversed children for pre-order walk
      stack.push(
        ...childrenOf(item.node)
          .map((node) => ({ depth: item.depth + 1, node }))
          .toReversed(),
      );
      return { done: false, next: undefined };
    },
  );
};
