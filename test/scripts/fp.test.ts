import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  collectItems,
  collectItemsAsync,
  follow,
  mapWithState,
  recordCell,
  stateCell,
  unfold,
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
});
