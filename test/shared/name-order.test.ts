/** Sorting named records: the admin tables and storage listings render in this
 * order, so pin the comparator's contract once. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sortByName } from "#shared/name-order.ts";

describe("sortByName", () => {
  it("orders named records by name in ascending locale order", () => {
    expect(
      sortByName([{ name: "b" }, { name: "A" }, { name: "c" }]).map(
        (row) => row.name,
      ),
    ).toEqual(["A", "b", "c"]);
  });

  it("leaves the input array unchanged", () => {
    const rows = [{ name: "b" }, { name: "a" }];
    sortByName(rows);
    expect(rows.map((row) => row.name)).toEqual(["b", "a"]);
  });

  it("orders no records into an empty array", () => {
    expect(sortByName([])).toEqual([]);
  });

  it("orders by the comparator the caller gives", () => {
    const rows = [{ name: "bb" }, { name: "aaa" }, { name: "c" }];

    expect(
      sortByName(
        rows,
        (first, second) => first.name.length - second.name.length,
      ).map((row) => row.name),
    ).toEqual(["c", "bb", "aaa"]);
  });
});
