import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { makeCounter } from "#shared/counter.ts";

describe("makeCounter", () => {
  test("hands out each number once, from zero", () => {
    const counter = makeCounter();
    expect([counter.next(), counter.next(), counter.next()]).toEqual([0, 1, 2]);
  });

  test("starts at the number it is given", () => {
    const counter = makeCounter(1);
    expect([counter.next(), counter.next()]).toEqual([1, 2]);
  });

  test("reads the value that next returns, without moving", () => {
    const counter = makeCounter(5);
    expect([counter.current(), counter.current()]).toEqual([5, 5]);
  });

  test("moves current on after each next", () => {
    const counter = makeCounter();
    const before = counter.current();
    counter.next();
    expect(counter.current()).toBe(before + 1);
  });

  test("keeps the state of each counter apart", () => {
    const first = makeCounter();
    const second = makeCounter();
    first.next();
    first.next();
    expect([first.current(), second.current()]).toEqual([2, 0]);
  });
});
