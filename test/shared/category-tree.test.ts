import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { BlindIndex } from "#crypto/sealed.ts";
import {
  categoryAncestorIds,
  categoryDescendantIds,
  categoryTree,
} from "#features/categories/tree.ts";
import { wouldCycle } from "#shared/tree.ts";
import type { Category } from "#types";

const category = (
  id: number,
  name: string,
  parentCategoryId: number | null,
  sortOrder: number,
): Category => ({
  description: "",
  id,
  name,
  parentCategoryId,
  slug: `slug-${id}`,
  slugIndex: `index-${id}` as BlindIndex,
  sortOrder,
});

describe("the category tree cycle guards", () => {
  it("orders siblings by sortOrder, then name, then id", () => {
    const all = [
      category(3, "Beta", null, 0),
      category(1, "Alpha", null, 2),
      category(2, "Beta", null, 0),
      category(4, "Alpha", null, 0),
    ];

    expect(categoryTree(all).map(({ category: one }) => one.id)).toEqual([
      4, 2, 3, 1,
    ]);
  });

  it("stops on cyclic parent data in tree, descendants, and cycle checks", () => {
    const all = [
      category(1, "Root", null, 1),
      category(2, "Two", 3, 1),
      category(3, "Three", 2, 1),
      category(4, "Child", 2, 1),
    ];

    expect(categoryTree(all).map(({ category: one }) => one.id)).toEqual([1]);
    expect([...categoryDescendantIds(all, 2)].toSorted()).toEqual([3, 4]);
    expect(
      wouldCycle(
        new Map([
          [1, null],
          [2, 3],
          [3, 2],
        ]),
        { id: 1, parentId: 2 },
      ),
    ).toBe(true);
  });

  it("collects the ancestor path and stops on a cycle", () => {
    const all = [
      category(1, "Root", null, 0),
      category(2, "Child", 1, 0),
      category(3, "Grandchild", 2, 0),
    ];
    expect([...categoryAncestorIds(all, 3)]).toEqual([3, 2, 1]);
    expect([...categoryAncestorIds(all, 1)]).toEqual([1]);

    const cyclic = [category(1, "One", 2, 0), category(2, "Two", 1, 0)];
    expect([...categoryAncestorIds(cyclic, 1)].toSorted()).toEqual([1, 2]);
  });
});
