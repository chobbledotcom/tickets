import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { nodesOf, type ProgramNode, walkNodes } from "#scripts/walk-nodes.ts";

describe("walk-nodes", () => {
  it("visits object nodes depth-first, parents before children, skipping primitives", () => {
    const leaf = { type: "Leaf", value: 1 };
    const second = { flag: true, type: "Second" };
    const branch = {
      children: [null, "ignored", leaf, second],
      empty: null,
      name: "branch",
      type: "Branch",
    };
    const root = { body: branch, count: 2, type: "Root" };

    expect(nodesOf(root).map((node) => node.type)).toEqual([
      "Root",
      "Branch",
      "Leaf",
      "Second",
    ]);
  });

  it("returns an empty list for null and primitive roots", () => {
    expect(nodesOf(null)).toEqual([]);
    expect(nodesOf(undefined)).toEqual([]);
    expect(nodesOf(42)).toEqual([]);
    expect(nodesOf("text")).toEqual([]);
  });

  it("omits skipped nodes and their subtrees", () => {
    const tree = {
      keep: { child: { type: "KeptChild" }, type: "Kept" },
      skipMe: { child: { type: "HiddenChild" }, type: "Skip" },
      type: "Root",
    };

    expect(
      nodesOf(tree, (node) => node.type === "Skip").map((node) => node.type),
    ).toEqual(["Root", "Kept", "KeptChild"]);
  });

  it("reuses the flattened list on consecutive unskipped calls for the same root", () => {
    const first = { child: { type: "A" }, type: "First" };
    const second = { child: { type: "B" }, type: "Second" };

    const firstWalk = nodesOf(first);
    const repeatWalk = nodesOf(first);
    expect(repeatWalk).toBe(firstWalk);

    const skippedWalk = nodesOf(first, (node) => node.type === "A");
    expect(skippedWalk.map((node) => node.type)).toEqual(["First"]);
    expect(nodesOf(first)).toBe(firstWalk);

    const secondWalk = nodesOf(second);
    expect(secondWalk.map((node) => node.type)).toEqual(["Second", "B"]);
    expect(secondWalk).not.toBe(firstWalk);
  });

  it("walks every node through walkNodes in pre-order", () => {
    const tree = { items: [{ type: "One" }, { type: "Two" }], type: "Root" };
    const seen: unknown[] = [];

    walkNodes(tree, (node: ProgramNode) => {
      // single-assignment-ignore: records visited nodes in test callback
      seen.push(node.type);
    });

    expect(seen).toEqual(["Root", "One", "Two"]);
  });
});
