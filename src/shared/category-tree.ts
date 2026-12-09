// effects: pure
/** The category tree, read from a loaded category set. Ordered siblings and
 *  depth-first traversal live here so the pages and the public tree share one
 *  order. */

import { iterateUntil } from "#fp";
import { compareByName } from "#shared/name-order.ts";
import type { Category } from "#types";

/** The dash prefix that shows a category's depth in a list. */
export const categoryIndent = (depth: number): string => "— ".repeat(depth);

/** One category label with its depth prefix. */
export const categoryLabel = (depth: number, name: string): string =>
  `${categoryIndent(depth)}${name}`;

type CategoryPosition = Pick<Category, "id" | "name" | "sortOrder">;

export const compareCategories = (
  a: CategoryPosition,
  b: CategoryPosition,
): number => a.sortOrder - b.sortOrder || compareByName(a, b) || a.id - b.id;

/** The child categories of `parentId`, by their order and name. `null` gives
 *  the top level. */
export function categoryChildren(
  all: readonly Category[],
  parentId: number | null,
): Category[] {
  return all
    .filter((category) => category.parentCategoryId === parentId)
    .toSorted(compareCategories);
}

export const categoriesByParent = (
  all: readonly Category[],
): Map<number | null, Category[]> =>
  Map.groupBy(all, (category) => category.parentCategoryId);

const orderedChildrenAtDepth = (
  byParent: ReadonlyMap<number | null, readonly Category[]>,
  parentId: number | null,
  depth: number,
): readonly { category: Category; depth: number }[] =>
  (byParent.get(parentId) ?? [])
    .toSorted(compareCategories)
    .map((category) => ({ category, depth }));

/** Every category in depth-first order, with its depth. */
export const categoryTree = (
  all: readonly Category[],
): readonly { category: Category; depth: number }[] => {
  const byParent = categoriesByParent(all);
  const result: { category: Category; depth: number }[] = [];
  const stack = orderedChildrenAtDepth(byParent, null, 0).toReversed();
  return iterateUntil<void, readonly { category: Category; depth: number }[]>(
    undefined,
    () => {
      // single-assignment-ignore: pops the next tree entry in O(1)
      const item = stack.pop();
      if (item === undefined) return { done: true, value: result };
      // single-assignment-ignore: appends depth-first entries in O(n)
      result.push(item);
      const children = orderedChildrenAtDepth(
        byParent,
        item.category.id,
        item.depth + 1,
      );
      // single-assignment-ignore: pushes reversed children for pre-order walk
      stack.push(...children.toReversed());
      return { done: false, next: undefined };
    },
  );
};

/** Every category id below `id`, at any depth. */
export const categoryDescendantIds = (
  all: readonly Category[],
  id: number,
): ReadonlySet<number> => {
  const byParent = categoriesByParent(all);
  const seen = new Set<number>([id]);
  const found = new Set<number>();
  const collectChild = (child: Category): number => {
    // single-assignment-ignore: records visited category ids in O(1)
    seen.add(child.id);
    // single-assignment-ignore: collects descendant ids in O(n)
    found.add(child.id);
    return child.id;
  };
  return iterateUntil<readonly number[], ReadonlySet<number>>(
    [id],
    (frontier) => {
      const next = frontier.flatMap((parentId) =>
        (byParent.get(parentId) ?? [])
          .filter((child) => !seen.has(child.id))
          .map(collectChild),
      );
      return next.length === 0
        ? { done: true, value: found }
        : { done: false, next };
    },
  );
};

/** Whether placing `id` under `parentId` can make a cycle. */
export const wouldCycle = (
  parentLinks: ReadonlyMap<number, number | null>,
  move: { id: number; parentId: number },
): boolean => {
  const seen = new Set<number>();
  return iterateUntil<number | null, boolean>(move.parentId, (current) => {
    if (current === null) return { done: true, value: false };
    if (current === move.id || seen.has(current)) {
      return { done: true, value: true };
    }
    // single-assignment-ignore: records visited ancestor ids in O(1)
    seen.add(current);
    return { done: false, next: parentLinks.get(current) ?? null };
  });
};

/** Why `id` cannot sit under `parentId`, or null when the placement is valid. */
export const categoryParentError = (
  parentLinks: ReadonlyMap<number, number | null>,
  id: number | null,
  parentId: number,
): "parent_missing" | "parent_cycle" | null => {
  if (!parentLinks.has(parentId)) return "parent_missing";
  return id !== null && wouldCycle(parentLinks, { id, parentId })
    ? "parent_cycle"
    : null;
};
