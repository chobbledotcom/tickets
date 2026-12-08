import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-quadratic-accumulation/rules.ts";

describe("check-quadratic-accumulation rules", () => {
  it("flags property spreads, destructured spreads, Map/Set clones, and concat in reduce", () => {
    const source = [
      "const a = xs.reduce((state, x) => ({ items: [...state.items, x] }), { items: [] });",
      "const b = xs.reduce(({ seen }, x) => ({ seen: new Set([...seen, x]) }), { seen: new Set() });",
      "const c = xs.reduce((acc, x) => acc.concat([x]), []);",
      "const d = xs.reduce((acc, [k, v]) => new Map([...acc, [k, v]]), new Map());",
      "const e = xs.reduce(async (pending, x) => { const acc = await pending; return [...acc, x]; }, Promise.resolve([]));",
      "const f = xs.reduceRight(([items = [], ...rest], x) => [[...items, x], rest.length], [[]]);",
      "const g = reduce((acc, x) => [...(acc as string[]), x], [])(xs);",
    ].join("\n");
    const issues = findIssues("bad.ts", source);
    expect(issues.map((issue) => issue.line)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(
      issues.every((issue) => issue.rule === "quadratic-accumulation"),
    ).toBe(true);
    assertStringIncludes(issues[0]?.fix ?? "", "O(n)");
  });

  it("flags lazyRef setters that rebuild a collection from the getter", () => {
    const source = [
      "const [getMap, setMap] = lazyRef(() => new Map());",
      "const add = (k: string, v: number) => {",
      "  const current = getMap();",
      "  setMap(new Map([...current, [k, v]]));",
      "};",
      "const [getList, setList] = lazyRef(() => []);",
      "const push = (x: number) => setList([...getList(), x]);",
    ].join("\n");
    const issues = findIssues("lazy.ts", source);
    expect(issues.map((issue) => issue.line)).toEqual([4, 7]);
  });

  it("allows O(1) state object updates, scalar folds, and non-accumulator spreads", () => {
    const source = [
      "const total = xs.reduce((sum, x) => sum + x, 0);",
      "const counts = xs.reduce((state, x) => ({ ...state, count: state.count + 1 }), { count: 0 });",
      "const merged = xs.reduce((acc, list) => acc + [...list].length, 0);",
      "const noParams = xs.reduce(() => 1, 0);",
      "const namedFn = xs.reduce(combine, 0);",
      "const other = obj.reduce(fn, 0);",
      "const [getScalar, setScalar] = lazyRef(() => 0);",
      "const [onlyGet] = lazyRef(() => []);",
      "const box = lazyRef(() => []);",
      "const nonCall = xs.reduce((acc, x) => { const y = [1, ...other]; return acc + y.length; }, 0);",
      "const restObj = xs.reduce(({ ...rest }, x) => rest.count + x, { count: 0 });",
      "const withUninit = xs.reduce((acc, x) => { let temp; return acc + x; }, 0);",
      "class C { #fn() { return 0; } f(xs: number[]) { return xs.reduce((acc, x) => acc + this.#fn() + x, 0); } }",
      "setScalar(getScalar() + 1);",
    ].join("\n");
    expect(findIssues("clean.ts", source)).toEqual([]);
  });
});
