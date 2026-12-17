import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  collectItems,
  collectItemsAsync,
  followAsync,
  mapAccum,
  mapWithState,
  recordCell,
  stateCell,
  unfold,
  unfoldWithState,
} from "#shared/fp-cells.ts";

describe("fp-cells", () => {
  it("reads, writes, and updates a stateCell", () => {
    const cell = stateCell(1);
    expect(cell.get()).toBe(1);
    expect(cell.write(5)).toBe(5);
    expect(cell.update((n) => n + 2)).toBe(7);
    expect(cell.get()).toBe(7);
  });

  it("patches a recordCell with either an object or a function", () => {
    const cell = recordCell({ a: 1, b: "x" });
    expect(cell.patch({ b: "y" })).toEqual({ a: 1, b: "y" });
    expect(cell.patch((current) => ({ a: current.a + 4 }))).toEqual({
      a: 5,
      b: "y",
    });
  });

  it("collects synchronous and async items and follows async state", async () => {
    expect(
      collectItems<number>((emit) => {
        emit(1);
        emit(2);
      }),
    ).toEqual([1, 2]);

    const asyncResult = await collectItemsAsync<number, string>((emit) => {
      emit(3);
      return Promise.resolve("done");
    });
    expect(asyncResult).toEqual({ items: [3], result: "done" });

    const final = await followAsync(0, (n) =>
      Promise.resolve(n < 3 ? n + 1 : undefined),
    );
    expect(final).toBe(3);
  });

  it("unfolds and maps with threaded state", () => {
    expect(
      unfold(0, (n) => (n < 3 ? { next: n + 1, value: n * 2 } : null)),
    ).toEqual([0, 2, 4]);
    expect(
      unfoldWithState((n: number) =>
        n < 2 ? { next: n + 1, value: n } : null,
      )(0),
    ).toEqual({ items: [0, 1], state: 2 });
    expect(
      mapAccum((sum: number, n: number) => [sum + n, sum + n])([1, 2, 3], 0),
    ).toEqual({
      items: [1, 3, 6],
      state: 6,
    });
    expect(mapWithState([1, 2], 10, (sum, n) => [sum + n, sum + n])).toEqual([
      11, 13,
    ]);
  });
});
