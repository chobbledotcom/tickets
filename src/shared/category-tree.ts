// effects: pure
/** The category tree, read from a loaded category set. Ordered siblings and
 *  depth-first traversal live here so the pages and the public tree share one
 *  order. */

import type { Category } from "#types";

/** The dash prefix that shows a category's depth in a list. */
export const categoryIndent = (depth: number): string => "— ".repeat(depth);

/** One category label with its depth prefix. */
export const categoryLabel = (depth: number, name: string): string =>
  `${categoryIndent(depth)}${name}`;

const compareCategories = (a: Category, b: Category): number =>
  a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id - b.id;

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

const groupByParent = (
  all: readonly Category[],
): Map<number | null, Category[]> =>
  Map.groupBy(all, (category) => category.parentCategoryId);

/** Every category in depth-first order, with its depth. */
export const categoryTree = (
  all: readonly Category[],
): readonly { category: Category; depth: number }[] => {
  const byParent = groupByParent(all);
  const walk = (
    parentId: number | null,
    depth: number,
  ): { category: Category; depth: number }[] =>
    (byParent.get(parentId) ?? [])
      .toSorted(compareCategories)
      .flatMap((category) => [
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
  const byParent = groupByParent(all);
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

/** Whether placing `id` under `parentId` can make a cycle. */
export const wouldCycle = (
  parentLinks: ReadonlyMap<number, number | null>,
  move: { id: number; parentId: number },
): boolean => {
  const walk = (current: number | null, seen: ReadonlySet<number>): boolean =>
    current === null
      ? false
      : current === move.id || seen.has(current)
        ? true
        : walk(parentLinks.get(current) ?? null, new Set([...seen, current]));
  return walk(move.parentId, new Set());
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
