import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  invalidStockLocationParentIds,
  stockAccessoryCycleRecords,
} from "#shared/stock/anomalies.ts";

describe("invalidStockLocationParentIds", () => {
  it("accepts a valid location hierarchy", () => {
    expect(
      invalidStockLocationParentIds([
        { id: 1, kind: "site", parentId: null, path: "WH1" },
        { id: 2, kind: "zone", parentId: 1, path: "WH1/A" },
        { id: 3, kind: "bin", parentId: 2, path: "WH1/A/B1" },
      ]),
    ).toEqual([]);
  });

  it("flags a root with a slash, missing parent, rank inversion, path mismatch, and cycle", () => {
    expect(
      invalidStockLocationParentIds([
        { id: 1, kind: "site", parentId: null, path: "WH1/BAD" },
        { id: 2, kind: "bin", parentId: 999, path: "WH1/ORPHAN" },
        { id: 3, kind: "bin", parentId: null, path: "B0" },
        { id: 4, kind: "site", parentId: 3, path: "B0/S1" },
        { id: 5, kind: "site", parentId: null, path: "WH2" },
        { id: 6, kind: "zone", parentId: 5, path: "WRONG/Z1" },
        { id: 7, kind: "zone", parentId: 8, path: "A/B" },
        { id: 8, kind: "zone", parentId: 7, path: "B/A" },
      ]),
    ).toEqual([1, 2, 4, 6, 7, 8]);
  });

  it("flags every location on a parent cycle even when one leg matches rank and path", () => {
    expect(
      invalidStockLocationParentIds([
        { id: 10, kind: "site", parentId: 11, path: "A" },
        { id: 11, kind: "zone", parentId: 10, path: "A/B" },
      ]),
    ).toEqual([10, 11]);
  });

  it("stops walking ancestors when an ancestor points to a missing parent", () => {
    expect(
      invalidStockLocationParentIds([
        { id: 20, kind: "site", parentId: 999, path: "A" },
        { id: 21, kind: "zone", parentId: 20, path: "A/B" },
      ]),
    ).toEqual([20]);
  });
});

describe("stockAccessoryCycleRecords", () => {
  it("returns empty for a diamond DAG with no cycle", () => {
    expect(
      stockAccessoryCycleRecords([
        { accessoryItemId: 2, parentItemId: 1 },
        { accessoryItemId: 3, parentItemId: 1 },
        { accessoryItemId: 4, parentItemId: 2 },
        { accessoryItemId: 4, parentItemId: 3 },
      ]),
    ).toEqual([]);
  });

  it("reports every edge on a 2-node or 3-node cycle", () => {
    expect(
      stockAccessoryCycleRecords([
        { accessoryItemId: 2, parentItemId: 1 },
        { accessoryItemId: 3, parentItemId: 2 },
        { accessoryItemId: 1, parentItemId: 3 },
        { accessoryItemId: 5, parentItemId: 4 },
      ]),
    ).toEqual(["1->2", "2->3", "3->1"]);
  });
});
