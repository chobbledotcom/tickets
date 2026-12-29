// effects: pure
/** The category tree, read from a loaded category set. Ordered siblings and
 *  depth-first traversal live here so the pages and the public tree share one
 *  order. */

import { compareByName } from "#shared/name-order.ts";
import {
  ancestorWalk,
  childrenByIds,
  depthFirst,
  subtreeIds,
  wouldCycle,
} from "#shared/tree.ts";
import type { Category } from "#types";

/** The dash prefix that shows a category's depth in a list. */
export const categoryIndent = (depth: number): string => "— ".repeat(depth);

/** One category label with its depth prefix. */
export const categoryLabel = (depth: number, name: string): string =>
  `${categoryIndent(depth)}${name}`;

type CategoryPosition = Pick<Category, "id" | "name" | "sortOrder">;
export type CategoryTreeRow = CategoryPosition &
  Pick<Category, "parentCategoryId">;

export const compareCategories = (
  a: CategoryPosition,
  b: CategoryPosition,
): number => a.sortOrder - b.sortOrder || compareByName(a, b) || a.id - b.id;

/** The child categories of `parentId`, by their order and name. `null` gives
 *  the top level. */
export function categoryChildren<Row extends CategoryTreeRow>(
  all: readonly Row[],
  parentId: number | null,
): Row[] {
  return all
    .filter((category) => category.parentCategoryId === parentId)
    .toSorted(compareCategories);
}

export const categoriesByParent = <Row extends CategoryTreeRow>(
  all: readonly Row[],
): Map<number | null, Row[]> =>
  Map.groupBy(all, (category) => category.parentCategoryId);

/** Every category in depth-first order, with its depth. */
export const categoryTree = <Row extends CategoryTreeRow>(
  all: readonly Row[],
): readonly { category: Row; depth: number }[] => {
  const byParent = categoriesByParent(all);
  const orderedChildren = (parentId: number | null): Row[] =>
    (byParent.get(parentId) ?? []).toSorted(compareCategories);
  return depthFirst(orderedChildren(null), (category) =>
    orderedChildren(category.id),
  ).map(({ node, depth }) => ({ category: node, depth }));
};

export const inCategoryOrder = <Row extends CategoryTreeRow>(
  rows: readonly Row[],
) => categoryTree(rows).map(({ category }) => category);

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
  // The set includes `id` itself, as callers expect.
  return new Set([id, ...ancestorWalk(parentById, id).ancestors.toReversed()]);
};

/** Every category id below `id`, at any depth. */
export const categoryDescendantIds: CategoryIdLookup = (all, id) =>
  subtreeIds(
    childrenByIds(
      all,
      (category) => category.parentCategoryId,
      (c) => c.id,
    ),
    id,
  );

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
