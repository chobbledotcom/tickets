import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  boundedGraphReport,
  interleaveCapped,
  invalidStockLocationParentIds,
  LOCATION_PARENT_RULE,
  stockAccessoryCycleRecords,
  unitAllocationOverlapRule,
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

describe("boundedGraphReport", () => {
  it("marks the check incomplete when rows exceed the budget and formats anomalies within it", () => {
    const rows = [
      { id: 1, kind: "site" as const, parentId: null, path: "A/BAD" },
      { id: 2, kind: "bin" as const, parentId: 99, path: "ORPHAN" },
    ];
    expect(boundedGraphReport(rows, 10, 1, LOCATION_PARENT_RULE)).toEqual({
      anomalies: [],
      incomplete: ["locations"],
    });
    expect(boundedGraphReport(rows, 1, 2, LOCATION_PARENT_RULE)).toEqual({
      anomalies: [
        {
          key: "stock_location_invalid_parent",
          recordId: "stock_location:1",
        },
      ],
      incomplete: [],
    });
  });
});

describe("unitAllocationOverlapRule and interleaveCapped", () => {
  const row = (
    stockItemId: number,
    startAt: string | null,
    endAt: string | null,
    quantity = 1,
  ) => ({
    endAt,
    listingDate: "",
    quantity,
    startAt,
    status: "reserved" as const,
    stockItemId,
  });

  it("flags overlapping unit allocations and unit quantities over 1 while allowing adjacent days", () => {
    const rule = unitAllocationOverlapRule("UTC");
    const rows = [
      row(1, "2026-06-13T00:00:00Z", "2026-06-14T00:00:00Z"),
      row(1, "2026-06-14T00:00:00Z", "2026-06-15T00:00:00Z"),
      row(2, "2026-06-13T00:00:00Z", "2026-06-15T00:00:00Z"),
      row(2, "2026-06-14T00:00:00Z", "2026-06-15T00:00:00Z"),
      row(3, "2026-06-13T00:00:00Z", "2026-06-14T00:00:00Z", 2),
    ];
    expect(boundedGraphReport(rows, 10, 10, rule)).toEqual({
      anomalies: [
        { key: "stock_allocation_overlap", recordId: "stock_item:2" },
        { key: "stock_allocation_overlap", recordId: "stock_item:3" },
      ],
      incomplete: [],
    });
    expect(boundedGraphReport(rows, 10, 2, rule)).toEqual({
      anomalies: [],
      incomplete: ["allocations"],
    });
  });

  it("interleaves dangling link buckets fairly up to the cap", () => {
    expect(interleaveCapped([[], []], 5)).toEqual([]);
    expect(
      interleaveCapped([["a1", "a2", "a3"], ["b1"], ["c1", "c2"]], 4),
    ).toEqual(["a1", "b1", "c1", "a2"]);
  });
});
