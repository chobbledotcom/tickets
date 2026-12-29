import { expect } from "@std/expect";
import { join } from "@std/path";
import { symbolicFindings } from "#scripts/check-tla/symbolic.ts";
import { rel } from "#scripts/project-root.ts";
import { tempDir } from "#test-utils/files.ts";

export const labelExpression = (value: string) =>
  `const label = \`Count: \${${value}}\`;`;

/* jscpd:ignore-start -- static data, not code */
const BASE_VALID = [
  'import { tickets, rows } from "./facts.ts";',
  'import { flatMap, identity, map } from "#fp";',
  'import { assert } from "@std/assert";',
  'import { add, and, eq, every, not, select, values, type Value } from "#scripts/verify-models/compiler/symbolic.ts";',
  "const { closed, count } = tickets.state;",
  "const ready = eq(count, 0);",
  "const convert = Boolean;",
  "const truthy = <T>(value: T) => Boolean(value);",
  "const flags = [closed, ready] as const;",
  "const byState = new Map<Value<boolean>, number>([[true, 1]]);",
  "const states = new Set<Value<boolean>>([true, false]);",
  "const invert = (value: typeof closed) => not(value);",
  "const change = (values: readonly (typeof closed)[]) => values.map(invert);",
  "change(flags).map(not);",
  "flags.map(identity);",
  "identity(ready);",
  "const invertFlags = map(not); invertFlags(flags);",
  "const addFlag = map((n: number) => eq(count, n)); addFlag([1, 2]);",
  "const expand = flatMap((n: number) => [eq(count, n), closed]); expand([1]);",
  "const readFlag = (read: () => { flag: typeof ready }) => not(read().flag);",
  "readFlag(() => ({ flag: closed, label: 'current' }));",
  "const transform = <T>(x: T) => x; flags.map(transform);",
  "map(not)(flags);",
  "flags['map'](flag => eq(flag, closed));",
  "flags.flatMap(flag => [flag, not(flag)]);",
  "const typed = closed satisfies Value<boolean>;",
  "invert(typed);",
  "assert(truthy(byState.get(false)));",
  "states.add(false);",
  "const copy = flags.slice(1).concat(flags);",
  "copy.at(0);",
  "const reverse = <T extends readonly (typeof ready)[]>(xs: T) => xs.toReversed();",
  "reverse(copy);",
  "const columns = Object.values(tickets.state);",
  "columns.map(() => not(ready));",
  "const all = (...tests: (typeof ready)[]) => tests.map(not);",
  "all(ready, closed);",
  "const wrapped = (flag: typeof ready): typeof ready => not(flag);",
  "wrapped(closed);",
  "const unchanged = (flag: typeof ready) => { return flag; };",
  "unchanged(ready);",
  "const empty = new Set;",
  "const step = tickets.step(and(not(closed), ready), { count: add(count, 1) });",
  "const guard = every(rows, row => eq(row.closed, closed));",
  "const limit = select(ready, 1, 2);",
  "const update = (fast: boolean) => fast ? ready : guard;",
  "const real = [{ closed: false, count: 3 }];",
  "real.some(row => !row.closed && row.count + 1 === 4);",
  "real.map(() => ready);",
  "real.map(Boolean).every(identity);",
  "map(Boolean)(real);",
  "if (convert(real.length) || Math.max(0, real.length) > 1) update(true);",
  "type Expression = { type: boolean };",
  "const inspect = (value: Expression) => !value || value.type;",
  "function shadow(Boolean: (x: typeof closed) => typeof closed) { Boolean(closed); }",
  "const zeros = () => not(ready); flags.map(zeros);",
  "const x: typeof both = { flag: closed, law: ready };",
  "const both = { flag: closed, law: ready };",
  "const chooseLaw = (test: (x: typeof ready) => typeof ready) => test(ready);",
  "chooseLaw(x => not(x));",
  "const keep = <T>(x: T): T => x; keep(closed);",
  "const invertPair = (p: typeof both) => and(not(p.flag), p.law);",
  "invertPair(both);",
  "const panel = { flags };",
  "Object.entries(panel);",
  "const first = ({ flag }: typeof both) => not(flag); first(both);",
  "const names = ['x']; for (const k in names) update(Boolean(k));",
  "for (const item of [guard, closed]) not(item);",
  "const use = (p: { flag: typeof ready }) => not(p.flag);",
  'const mode = (p: {flag: typeof ready; mode: string}) => not(p.flag); mode({flag: ready, mode: "fast" as const});',
  "const checkAll = (xs: readonly Value<boolean>[]) => xs.map(x => eq(x, true)); checkAll(flags);",
  "const noted = { flag: closed, note: 'keep' }; use(noted);",
  "const pairs = [noted, { flag: ready, note: 'other' }]; pairs.map(use);",
  "const terms: readonly Value<boolean>[] = flags; all(...flags);",
  "const join = (x: typeof ready) => [x]; flags.flatMap(join);",
  "const args = (x: number) => Boolean(x); real.map(r => args(r.count));",
  "const plain = [1,2].map(function () { return arguments[0] + 1; });",
  "const ctx: { flag: typeof closed; note: string } = noted;",
  "const promise = async () => closed;",
  "const index: Record<string, typeof closed> = { a: closed };",
  "Object.entries(index); Object.values(index);",
  "const exact = (flag: typeof ready) => flag; const known = flags.map(exact);",
  "const again = () => ({ read() { return ready; } });",
  "function pair(x: typeof ready) { return { flag: x }; }",
  "const list = [closed,ready]; const more = list.concat(ready);",
  "const rawUnknown: unknown = 1; const plainUnknown = [1,rawUnknown];",
  "const choose = (b: boolean) => b ? closed : ready;",
  "const copyMore = [...flags];",
  "interface Chain { next?: Chain; flag: typeof ready; name: string }",
  "interface Flags { next?: Flags; flag: typeof ready }",
  "const leaf: Chain = {flag: closed, name: 'leaf'}; const tree: Flags = leaf;",
  "const nested = (value: { flag: typeof ready } | { flag: typeof closed, label: string }) => use(value);",
  "const inspectAsync = async () => ({note: 'real'}); Boolean(await inspectAsync());",
  "const wrapper = () => ({flag: closed, label: 'z'}); const pick: () => {flag: typeof ready} = wrapper;",
  "const preserve = (xs: readonly (typeof ready)[]) => xs.map(not); preserve([...flags]);",
  "const forPass = (check: (n: number) => typeof ready) => and(check(1), check(2));",
  "forPass((n: number) => eq(count, n));",
  "const useValue = (cb: (x: typeof ready) => Value<boolean>) => eq(cb(closed), true);",
  "useValue(not);",
  "const apply = (term: typeof ready, cb: (x: typeof ready) => Value<boolean>) => eq(cb(term), true);",
  "apply(closed, not);",
  "const patch: {flag?: unknown} = {}; const safeRecord = {...both, note: 'ok'};",
  "const keepFlag = {...patch, closed}; const obj = {flag: ready, ...{note: 'ok'}};",
  "const make = () => closed; const read: () => typeof ready = make;",
  "const inputs = [1]; const labelledFlags = [...inputs, ready];",
  "const spreadPlain = { ...{kind: 'label'}, description: 'ok' };",
  "const ordinal = flags[real.length];",
  "const prefix = [1, 2] as const; const withFlag = [...prefix, closed] as const;",
  "const readonlyFlags: readonly (typeof ready)[] = flags;",
  "const clone = [...readonlyFlags]; flags.concat(readonlyFlags); flags.flatMap(() => readonlyFlags);",
  "const collect = (...xs: readonly (typeof ready)[]) => xs.map(not); collect(ready);",
  "const noItems = [] as const; const moreFlags = [...noItems, ready]; flags.flatMap(() => noItems);",
  "const optional = (xs?: readonly (typeof ready)[]) => xs?.map(not);",
  "type MaybeFlag = { kind: 'flag'; flag: typeof ready } | { kind: 'empty' };",
  "const boxed: MaybeFlag = { kind: 'flag', flag: closed };",
  "const either: {flag: typeof ready} | false = {flag: closed};",
  "Object.values({a: {flag: closed}, b: 'plain'});",
  "const mixed = [closed, rawUnknown] as const; not(mixed[0]);",
  "const format = (_flag: typeof ready): string => 'ready';",
  "const knownFormat: typeof format = format; knownFormat(ready);",
  "const numbers: Record<number, typeof ready> = {0: closed};",
  "const tag = Symbol(); const symbols: Record<symbol, typeof ready> = {[tag]: closed};",
  labelExpression("real.length"),
];
/* jscpd:ignore-end */

/** Check that the valid expressions pass and every invalid snippet fails on its own line. */
export const expectSymbolicCases = async (invalid: readonly string[]) => {
  using dir = tempDir();
  await Deno.writeTextFile(
    join(dir.path, "facts.ts"),
    `import { machine, facts } from "#scripts/verify-models/compiler/symbolic.ts";
     const schema = { closed: "Bool", count: "Int" } as const;
     export const tickets = machine(schema);
     export const rows = facts("Rows", schema);`,
  );
  const file = join(dir.path, "checkout.ts");
  const cases = invalid.map((line) => `async () => { ${line} };`);
  await Deno.writeTextFile(file, [...BASE_VALID, ...cases].join("\n"));
  const found = await symbolicFindings([file]);
  expect(found).toEqual(
    invalid.map((_, index) =>
      expect.stringContaining(
        `${rel(file)}:${BASE_VALID.length + index + 1} [native-expression]`,
      ),
    ),
  );
};
