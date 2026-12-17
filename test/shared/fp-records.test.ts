import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  foldGroupedForKeys,
  groupToMapForKeys,
  idSet,
  loadByUniqueIds,
  mapGroupedRows,
  mapMapValues,
  refusalOf,
  replaceMatching,
  withoutKey,
  withoutKeys,
} from "#shared/fp-records.ts";

describe("record helpers", () => {
  it("refusalOf builds a function that throws its message", () => {
    expect(refusalOf("No such row")).toThrow("No such row");
  });

  it("withoutKey leaves out the one key and keeps the rest", () => {
    expect(withoutKey("secret")({ id: 1, secret: "x" })).toEqual({ id: 1 });
  });

  it("withoutKeys leaves out each key of the set and keeps the rest", () => {
    const strip = withoutKeys(new Set(["a", "c", "absent"]));

    expect(strip({ a: 1, b: 2, c: 3 })).toEqual({ b: 2 });
    expect(withoutKeys(new Set())({ a: 1 })).toEqual({ a: 1 });
  });

  it("idSet collects item ids into a Set", () => {
    expect(idSet([{ id: 1 }, { id: 2 }, { id: 1 }])).toEqual(new Set([1, 2]));
  });

  it("foldGroupedForKeys and groupToMapForKeys default absent keys", () => {
    const rows = [
      { k: "a", v: 1 },
      { k: "a", v: 2 },
    ];
    const summed = foldGroupedForKeys(
      ["a", "b"],
      (row: { k: string; v: number }) => row.k,
      (group) => group.reduce((acc, row) => acc + row.v, 0),
    )(rows);
    expect([...summed]).toEqual([
      ["a", 3],
      ["b", 0],
    ]);

    const grouped = groupToMapForKeys(
      ["a", "b"],
      (row: { k: string; v: number }) => row.k,
      (row) => row.v,
    )(rows);
    expect([...grouped]).toEqual([
      ["a", [1, 2]],
      ["b", []],
    ]);
  });

  it("loadByUniqueIds short-circuits empty lists and deduplicates ids", async () => {
    let calls = 0;
    const empty = await loadByUniqueIds([], () => {
      calls++;
      return Promise.resolve(new Map());
    });
    expect(empty.size).toBe(0);
    expect(calls).toBe(0);

    const loaded = await loadByUniqueIds([2, 1, 2], (ids) => {
      calls++;
      return Promise.resolve(new Map(ids.map((id) => [id, id * 10])));
    });
    expect(calls).toBe(1);
    expect([...loaded]).toEqual([
      [2, 20],
      [1, 10],
    ]);
  });

  it("mapGroupedRows, mapMapValues, and replaceMatching reshape collections", () => {
    const grouped = mapGroupedRows(
      [
        { group: "x", n: 1 },
        { group: "x", n: 2 },
        { group: "y", n: 3 },
      ],
      (row) => row.group,
      (key, first, rows) => `${key}:${first.n}:${rows.length}`,
    );
    expect(grouped).toEqual(["x:1:2", "y:3:1"]);

    const doubled = mapMapValues(
      new Map([
        ["a", 1],
        ["b", 2],
      ]),
      (value, key) => `${key}=${value * 2}`,
    );
    expect([...doubled]).toEqual([
      ["a", "a=2"],
      ["b", "b=4"],
    ]);

    const replaced = replaceMatching(
      [1, 2, 3, 4],
      (n) => n % 2 === 0,
      [20, 40],
      (n, replacement) => n + replacement,
      "missing",
    );
    expect(replaced).toEqual([1, 22, 3, 44]);
  });
});
