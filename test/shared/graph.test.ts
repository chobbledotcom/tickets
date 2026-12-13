import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { parentChain } from "#shared/graph.ts";

const parentIn =
  (parents: Record<number, number | null>) =>
  (node: number): number | null | undefined =>
    parents[node];

describe("shared > graph > parentChain", () => {
  it("walks from the start to the root, start first", () => {
    const parentOf = parentIn({ 1: null, 2: 1, 3: 2 });
    expect(parentChain(3, parentOf)).toEqual([3, 2, 1]);
    expect(parentChain(1, parentOf)).toEqual([1]);
  });

  it("leaves out a node that the parents do not hold", () => {
    expect(parentChain(9, parentIn({ 1: null }))).toEqual([]);
    expect(parentChain(2, parentIn({ 2: 7 }))).toEqual([2]);
  });

  it("stops at a repeated node", () => {
    expect(parentChain(10, parentIn({ 10: 11, 11: 10 }))).toEqual([10, 11]);
  });
});
