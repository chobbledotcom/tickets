// effects: pure
/** The category tree, read from a loaded category set. Ordered siblings and
 *  depth-first traversal live here so the pages and the public tree share one
 *  order. */

import type { Category } from "#types";

/** The dash prefix that shows a category's depth in a list. */
export const categoryIndent = (depth: number): string => "— ".repeat(depth);

/** The child categories of `parentId`, by their order and name. `null` gives
 *  the top level. */
export function categoryChildren(
  all: readonly Category[],
  parentId: number | null,
): Category[] {
  return all
    .filter((category) => category.parentCategoryId === parentId)
    .toSorted(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        a.name.localeCompare(b.name) ||
        a.id - b.id,
    );
}

/** Every category in depth-first order, with its depth. */
export const categoryTree = (
  all: readonly Category[],
): readonly { category: Category; depth: number }[] => {
  const walk = (
    parentId: number | null,
    depth: number,
  ): { category: Category; depth: number }[] =>
    categoryChildren(all, parentId).flatMap((category) => [
      { category, depth },
      ...walk(category.id, depth + 1),
    ]);
  return walk(null, 0);
};

/** Every category id below `id`, at any depth. */
export const categoryDescendantIds = (
  all: readonly Category[],
  id: number,
): ReadonlySet<number> => {
  const byParent = Map.groupBy(all, (category) => category.parentCategoryId);
  const below = (
    parentId: number,
    seen: ReadonlySet<number>,
  ): readonly number[] =>
    (byParent.get(parentId) ?? []).flatMap((child) =>
      seen.has(child.id)
        ? []
        : [child.id, ...below(child.id, new Set([...seen, child.id]))],
    );
  return new Set(below(id, new Set([id])));
};
