// effects: pure
/** The category tree, read from a loaded category set. Ordered siblings and
 *  depth-first traversal live here so the pages and the public tree share one
 *  order. */

import { groupToMap } from "#fp";
import { compareByName } from "#shared/name-order.ts";
import {
  ancestorWalk,
  depthFirst,
  subtreeIds,
  withoutNullKeys,
  wouldCycle,
} from "#shared/tree.ts";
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

/** Every category in depth-first order, with its depth. */
export const categoryTree = (
  all: readonly Category[],
): readonly { category: Category; depth: number }[] => {
  const byParent = categoriesByParent(all);
  const orderedChildren = (parentId: number | null): Category[] =>
    (byParent.get(parentId) ?? []).toSorted(compareCategories);
  return depthFirst(orderedChildren(null), (category) =>
    orderedChildren(category.id),
  ).map(({ node, depth }) => ({ category: node, depth }));
};

/** One direction of category ids from a stored category set. */
type CategoryIdLookup = (
  all: readonly Category[],
  id: number,
) => ReadonlySet<number>;

/** Every category id above `id`, including `id`. A cyclic parent chain stops
 *  at the first repeated id. */
export const categoryAncestorIds: CategoryIdLookup = (all, id) => {
  const parentById = new Map(
    all.map((category) => [category.id, category.parentCategoryId]),
  );
  // Self first, then each parent up to the root, matching the old chain order.
  return new Set([id, ...ancestorWalk(parentById, id).ancestors.toReversed()]);
};

/** Every category id below `id`, at any depth. */
export const categoryDescendantIds: CategoryIdLookup = (all, id) => {
  const childrenByParent = new Map(
    withoutNullKeys([
      ...groupToMap<Category, number | null, number>(
        (category) => category.parentCategoryId,
        (category) => category.id,
      )(all),
    ]),
  );
  return subtreeIds(childrenByParent, id);
};

export { wouldCycle };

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
