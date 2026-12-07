import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { BlindIndex } from "#crypto/sealed.ts";
import {
  categoryChildren,
  categoryDescendantIds,
  categoryTree,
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

describe("the category tree", () => {
  it("orders siblings by their order, then name, then id", () => {
    const all = [
      category(1, "Late", null, 2),
      category(2, "First", null, 1),
      category(3, "Same order", null, 1),
    ];

    expect(categoryChildren(all, null).map((one) => one.name)).toEqual([
      "First",
      "Same order",
      "Late",
    ]);
    expect(categoryChildren(all, 1)).toEqual([]);
    expect(
      categoryChildren(
        [category(8, "Same", null, 1), category(7, "Same", null, 1)],
        null,
      ).map((one) => one.id),
    ).toEqual([7, 8]);
  });

  it("walks the tree depth first", () => {
    const all = [
      category(1, "Parent", null, 1),
      category(2, "Child", 1, 1),
      category(3, "Grandchild", 2, 1),
    ];

    expect(
      categoryTree(all).map(({ category: one, depth }) => [one.name, depth]),
    ).toEqual([
      ["Parent", 0],
      ["Child", 1],
      ["Grandchild", 2],
    ]);
  });

  it("collects every descendant and stops on bad data that loops", () => {
    const all = [
      category(1, "One", 2, 1),
      category(2, "Two", 1, 1),
      category(3, "Three", 1, 1),
    ];

    expect([...categoryDescendantIds(all, 1)].toSorted()).toEqual([2, 3]);
  });
});
