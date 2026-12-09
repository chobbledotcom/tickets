import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { BlindIndex } from "#crypto/sealed.ts";
import {
  categoryDescendantIds,
  categoryTree,
  wouldCycle,
} from "#shared/category-tree.ts";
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
});
