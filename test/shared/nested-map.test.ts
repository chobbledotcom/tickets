import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { groupToNestedMap } from "#shared/nested-map.ts";

describe("groupToNestedMap", () => {
  it("groups rows into nested maps, keeping the last value on repeated inner keys", () => {
    const rows = [
      { key: "x", outer: 1, value: "first" },
      { key: "y", outer: 1, value: "second" },
      { key: "x", outer: 1, value: "updated" },
      { key: "z", outer: 2, value: "other" },
    ];
    const nested = groupToNestedMap(
      (row: (typeof rows)[number]) => row.outer,
      (row) => [row.key, row.value] as const,
    )(rows);
    expect([...nested.keys()]).toEqual([1, 2]);
    expect([...nested.get(1)!]).toEqual([
      ["x", "updated"],
      ["y", "second"],
    ]);
    expect([...nested.get(2)!]).toEqual([["z", "other"]]);
  });
});
