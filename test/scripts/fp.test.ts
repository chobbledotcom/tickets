import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  claimUnique,
  collectItems,
  collectItemsAsync,
  discoverGraph,
  firstDuplicateBy,
  follow,
  hasOwnKey,
  mapFileIo,
  mapSubprocessIo,
  mapWithState,
  ownValue,
  recordCell,
  stateCell,
  unfold,
  uniqueMapBy,
  walkGraphAsync,
  walkReachable,
} from "#scripts/fp.ts";

describe("scripts/fp", () => {
  it("tracks immutable values with stateCell and recordCell", () => {
    const count = stateCell(1);
    expect(count.get()).toBe(1);
    expect(count.update((n) => n + 2)).toBe(3);
    expect(count.write(10)).toBe(10);
    expect(count.get()).toBe(10);

    const record = recordCell({ active: false, count: 0 });
    expect(record.patch({ active: true })).toEqual({ active: true, count: 0 });
    expect(record.get()).toEqual({ active: true, count: 0 });
  });

  it("stores null in stateCell without resetting to initial", () => {
    const label = stateCell<string | null>("initial");
    expect(label.write(null)).toBe(null);
    expect(label.get()).toBe(null);
    expect(label.update((current) => current ?? "after-null")).toBe(
      "after-null",
    );
    expect(label.get()).toBe("after-null");
  });

  it("collects sync and async callback items", async () => {
    const sync = collectItems<number>((emit) => {
      emit(1);
      emit(2);
    });
    expect(sync).toEqual([1, 2]);

    const asyncResult = await collectItemsAsync<string, number>((emit) => {
      emit("a");
      emit("b");
      return Promise.resolve(42);
    });
    expect(asyncResult).toEqual({ items: ["a", "b"], result: 42 });
  });

  it("follows chains and unfolds steps", () => {
    const links = new Map([
      ["a", "b"],
      ["b", "c"],
    ]);
    expect(follow("a", (key) => links.get(key))).toBe("c");

    const range = unfold(0, (n) =>
      n < 3 ? { next: n + 1, value: n * 2 } : null,
    );
    expect(range).toEqual([0, 2, 4]);
  });

  it("maps items with threaded state", () => {
    const running = mapWithState([2, 3, 5], 0, (total, item) => [
      total + item,
      total + item,
    ]);
    expect(running).toEqual([2, 5, 10]);

    const acrossNull = mapWithState<string | null, string | null, string>(
      [null, "next"],
      "initial",
      (current, item) => [item, current ?? "was-null"],
    );
    expect(acrossNull).toEqual(["initial", "was-null"]);
  });

  it("walks sync and async graphs breadth-first without revisits", async () => {
    const edges = new Map<string, readonly string[]>([
      ["a", ["b", "c"]],
      ["b", ["c", "d"]],
      ["c", ["a"]],
      ["d", []],
    ]);
    expect(walkReachable(["a", "a"], (node) => edges.get(node) ?? [])).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);

    const visited = await walkGraphAsync(["a"], (node) =>
      Promise.resolve({
        ...(node === "c" ? {} : { item: node.toUpperCase() }),
        next: edges.get(node) ?? [],
      }),
    );
    expect(visited).toEqual(["A", "B", "D"]);
  });

  it("discovers keyed state graphs with sequential ids", () => {
    const graph = discoverGraph(
      "start",
      (state) => state,
      (state, source, resolve) =>
        state === "start"
          ? [
              { source, target: resolve("next") },
              { source, target: resolve("start") },
            ]
          : [{ source, target: resolve("next") }],
    );
    expect(graph).toEqual({
      edges: [
        { source: 0, target: 1 },
        { source: 0, target: 0 },
        { source: 1, target: 1 },
      ],
      states: ["start", "next"],
    });
  });

  it("finds first duplicate keys and builds unique maps", () => {
    const firstDup = firstDuplicateBy((item: { id: string }) => item.id);
    expect(firstDup([{ id: "a" }, { id: "b" }])).toBe(undefined);
    expect(firstDup([{ id: "a" }, { id: "b" }, { id: "a" }])).toBe("a");

    const indexed = uniqueMapBy(
      [
        { id: "a", value: 1 },
        { id: "b", value: 2 },
      ],
      (item) => item.id,
      (key) => {
        throw new Error(`dup ${key}`);
      },
    );
    expect([...indexed.entries()]).toEqual([
      ["a", { id: "a", value: 1 }],
      ["b", { id: "b", value: 2 }],
    ]);
    expect(() =>
      uniqueMapBy(
        [
          { id: "a", value: 1 },
          { id: "a", value: 2 },
        ],
        (item) => item.id,
        (key) => {
          throw new Error(`dup ${key}`);
        },
      ),
    ).toThrow("dup a");
  });

  it("reports duplicates in second-occurrence scan order", () => {
    const claim = claimUnique<string>();
    expect(claim("a")).toBe(true);
    expect(claim("b")).toBe(true);
    expect(claim("b")).toBe(false);

    const firstDup = firstDuplicateBy((item: { id: string }) => item.id);
    expect(firstDup([{ id: "a" }, { id: "b" }, { id: "b" }, { id: "a" }])).toBe(
      "b",
    );

    expect(() =>
      uniqueMapBy(
        [
          { id: "a", value: 1 },
          { id: "b", value: 2 },
          { id: "b", value: 3 },
          { id: "a", value: 4 },
        ],
        (item) => item.id,
        (key, group) => {
          throw new Error(
            `dup ${key}:${group.map((entry) => entry.value).join(",")}`,
          );
        },
      ),
    ).toThrow("dup b:2,3");
  });

  it("reads own record properties without matching Object.prototype", () => {
    const record: Record<string, number> = { alpha: 1 };
    expect(hasOwnKey(undefined, "alpha")).toBe(false);
    expect(hasOwnKey(record, "alpha")).toBe(true);
    expect(hasOwnKey(record, "toString")).toBe(false);
    expect(hasOwnKey(record, "constructor")).toBe(false);
    expect(ownValue(undefined, "alpha")).toBe(undefined);
    expect(ownValue(record, "alpha")).toBe(1);
    expect(ownValue(record, "toString")).toBe(undefined);
  });

  it("maps async tasks with bounded file and subprocess concurrency", async () => {
    const fileResults = await mapFileIo((n: number) => Promise.resolve(n * 2))([
      1, 2, 3,
    ]);
    const subprocessResults = await mapSubprocessIo((n: number) =>
      Promise.resolve(n + 1),
    )([1, 2, 3]);
    expect(fileResults).toEqual([2, 4, 6]);
    expect(subprocessResults).toEqual([2, 3, 4]);
  });
});
