import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  categoryIdsForRow,
  categoryKey,
  categoryNodes,
  categoryPathsFor,
  ensureCategoryTree,
} from "#scripts/importers/etsy/categories.ts";
import { scriptedTransport } from "#test/scripts/importers/transport-support.ts";
import { categoryCreateRoutes, siteCategory } from "./import-support.ts";

const path = ["Bath & Beauty", "Spa & Relaxation", "Spa Kits & Gifts"];

describe("Etsy categories", () => {
  it("builds one parent-first node for each step of each path", () => {
    expect(categoryNodes([path, ["Bath & Beauty", "Skincare"], path])).toEqual([
      {
        key: categoryKey(["Bath & Beauty"]),
        name: "Bath & Beauty",
        parentKey: null,
      },
      {
        key: categoryKey(["Bath & Beauty", "Spa & Relaxation"]),
        name: "Spa & Relaxation",
        parentKey: categoryKey(["Bath & Beauty"]),
      },
      {
        key: categoryKey(path),
        name: "Spa Kits & Gifts",
        parentKey: categoryKey(["Bath & Beauty", "Spa & Relaxation"]),
      },
      {
        key: categoryKey(["Bath & Beauty", "Skincare"]),
        name: "Skincare",
        parentKey: categoryKey(["Bath & Beauty"]),
      },
    ]);
  });

  it("creates only the missing categories below their stored parents", async () => {
    const { calls, transport } = scriptedTransport(categoryCreateRoutes());
    const tree = await ensureCategoryTree(
      transport,
      [path, ["Bath & Beauty", "Skincare"]],
      [siteCategory(10, "Bath & Beauty"), siteCategory(11, "Skincare", 10)],
    );
    expect(tree.created).toBe(2);
    expect(calls.map((call) => call.body)).toEqual([
      {
        description: "",
        name: "Spa & Relaxation",
        parent_category_id: 10,
      },
      {
        description: "",
        name: "Spa Kits & Gifts",
        parent_category_id: 100,
      },
    ]);
    expect(categoryIdsForRow(path, [], tree.idsByPath)).toEqual([10, 100, 101]);
    expect(
      categoryIdsForRow(["Bath & Beauty", "Skincare"], [], tree.idsByPath),
    ).toEqual([10, 11]);
  });

  it("keeps every stored category and creates nothing", async () => {
    const { calls, transport } = scriptedTransport({});
    const tree = await ensureCategoryTree(
      transport,
      [path],
      [
        siteCategory(10, "Bath & Beauty"),
        siteCategory(11, "Spa & Relaxation", 10),
        siteCategory(12, "Spa Kits & Gifts", 11),
      ],
    );
    expect(tree.created).toBe(0);
    expect(calls).toEqual([]);
    expect(categoryIdsForRow(path, [], tree.idsByPath)).toEqual([10, 11, 12]);
  });

  it("links the Etsy path and each shop section", () => {
    expect(categoryPathsFor(path, ["Skin Care"])).toEqual([
      path,
      ["Skin Care"],
    ]);
    expect(categoryPathsFor([], ["Skin Care", "Christmas Gifts"])).toEqual([
      ["Skin Care"],
      ["Christmas Gifts"],
    ]);
    expect(categoryPathsFor([], [])).toEqual([]);
    const ids = new Map([
      [categoryKey(["Bath & Beauty"]), 10],
      [categoryKey(["Bath & Beauty", "Spa & Relaxation"]), 11],
      [categoryKey(path), 12],
      [categoryKey(["Skin Care"]), 20],
    ]);
    expect(categoryIdsForRow(path, ["Skin Care"], ids)).toEqual([
      10, 11, 12, 20,
    ]);
  });
});
