import { expect } from "@std/expect";
import { join } from "@std/path";
import { it } from "@std/testing/bdd";
import { symbolicFindings } from "#scripts/check-tla/symbolic.ts";
import { rel } from "#scripts/project-root.ts";
import { tempDir } from "#test-utils/files.ts";

it("distinguishes model expressions from ordinary values across imports and callbacks", async () => {
  using dir = tempDir();
  await Deno.writeTextFile(
    join(dir.path, "facts.ts"),
    `import { machine, facts } from "#scripts/verify-models/symbolic.ts";
     const schema = { closed: "Bool", count: "Int" } as const;
     export const tickets = machine(schema);
     export const rows = facts("Rows", schema);`,
  );
  const file = join(dir.path, "checkout.ts");
  const label = (value: string) => `const label = \`Count: \${${value}}\`;`;
  const valid = [
    'import { tickets, rows } from "./facts.ts";',
    'import { identity, map } from "#fp";',
    'import { assert } from "@std/assert";',
    'import { add, and, eq, every, not, select, values, type Value } from "#scripts/verify-models/symbolic.ts";',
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
    label("real.length"),
  ];
  const invalid = [
    "tickets.step(!tickets.state.closed, {});",
    "const a = ready && closed;",
    "const b = closed || guard;",
    "const c = ready ? count : limit;",
    "if (guard) update(false);",
    "const same = closed === ready;",
    "const differs = (value: Value<number>) => value !== 1;",
    "const alias = (value: Readonly<typeof ready>) => !value;",
    "const tooMany = 1 < count;",
    "const next = count + 1;",
    "const negative = -count;",
    "const narrowed = <T extends typeof ready>(value: T) => !value;",
    "const cast = !(closed as unknown as boolean);",
    "every(rows, ({ closed: flag }) => !flag);",
    "every(values(1, 2), n => n <= 2);",
    "rows.indexed((row, index) => index === row.count ? step : step);",
    "[closed, guard].map(item => !item);",
    "while (closed) break;",
    "do {} while (ready);",
    "for (; guard;) break;",
    "switch (count) { case 0: break; }",
    "switch (true) { case closed: break; }",
    label("count"),
    "const field = real[count];",
    "const keyed = { [count]: 1 };",
    "let selected = ready; selected ||= guard;",
    "let selected = ready; selected = closed;",
    "let n = count; n++;",
    "convert(guard);",
    "new Boolean(ready);",
    "Number(count);",
    "String(ready);",
    "Math.min(0, count);",
    "Object.is(ready, closed);",
    "closed.valueOf();",
    "real.filter(() => ready);",
    "[closed, ready].some(Boolean);",
    "isNaN(count);",
    "[ready].includes(closed);",
    "const kind = typeof ready;",
    "const missing = ready === undefined;",
    "const marked = 'render' in closed;",
    "const fallback = count ?? 0;",
    "[closed, guard].map(Boolean).every(Boolean);",
    "flags.map(convert);",
    "flags.map(truthy);",
    "flags.map((value: unknown) => !!value);",
    "flags['map'](Boolean);",
    "(flags['map'])(Boolean);",
    "(flags.some!)(identity);",
    "(flags['map'] satisfies typeof flags.map)(Boolean);",
    "(flags.map as typeof flags.map)(Boolean);",
    "(<typeof flags.map>flags.map)(Boolean);",
    "map(Boolean)(flags).every(Boolean);",
    "const coerce = map(Boolean); coerce(flags);",
    "[closed].some(identity);",
    "flags['every'](identity);",
    "real['filter'](() => closed);",
    "flags.filter(() => ready as unknown as boolean);",
    "real.filter(() => ready as unknown as boolean);",
    "const hidden = closed as unknown; if (hidden) update(false);",
    "const hidden: unknown = ready; if (hidden) update(false);",
    "const hidden: unknown[] = [closed]; hidden.some(Boolean);",
    "const hidden = <unknown>ready; if (hidden) update(false);",
    "if ((ready as unknown) satisfies unknown) update(false);",
    "const hidden = closed!; if (hidden) update(false);",
    "truthy(ready);",
    "truthy(ready satisfies Value<boolean>);",
    "const hide = <T>(v: { flag: T }) => !!v.flag; hide({ flag: closed });",
    "const check = <T>(f: () => T) => !!f(); check(() => closed);",
    "const dict: Record<string, typeof ready> = { closed }; JSON.stringify(dict);",
    "function accept(x: typeof ready): boolean; function accept(x: unknown): boolean; function accept(x: unknown) { return !!x; } flags.map(accept);",
    "every(rows, (row, other?: typeof ready) => eq(row.closed, ready));",
    "assert(closed);",
    "assert(eq(count, 1));",
    "function ok(x: typeof ready): asserts x {} ok(ready);",
    "closed['valueOf']();",
    "byState.get(closed);",
    "byState['set'](closed, 2);",
    "byState.delete(ready);",
    "states.add(closed);",
    "states.has(ready);",
    "states.delete(ready);",
    "new Set(flags);",
    "new Map([[closed, 1]]);",
    "new Map([[1, closed]]);",
    "JSON.stringify({ flags });",
    "const hidden = (): unknown => ready; if (hidden()) update(false);",
    "function hide(): unknown { return closed; } if (hide()) update(false);",
    "let hidden: unknown; hidden = ready; if (hidden) update(false);",
    "const cast = Boolean as (flag: typeof ready) => boolean; cast(ready);",
    "const typed: (flag: typeof ready) => boolean = truthy; flags.map(typed);",
    "const typed: (flag: typeof ready) => boolean = truthy; typed(ready);",
    "flags.slice(0).every(Boolean);",
    "const fn = (x: unknown) => x ? closed : ready; flags.map(fn);",
    "const matches = (a: unknown, b: unknown) => a === b; matches(ready, closed);",
    "const generic = <T>(x: T) => x ? x : x; generic(ready);",
    "const hide = (value: { check: unknown }) => !!value.check; hide({ check: closed });",
    "class Query<T> extends Array<T> { test() { return !!this[0]; } } const q = new Query<typeof ready>(); q[0] = ready; q.test();",
    "flags.at(closed as unknown as number);",
    "flags['some'](Boolean);",
    "Boolean.call(null, closed);",
    "new Set([{ flag: ready }]);",
    "new Map([[closed, 1] as const]);",
    "every(values(false, true), (x: unknown) => x ? not(closed) : closed);",
    "every(values(false, true), <T>(x: T) => x ? not(closed) : closed);",
    "rows.indexed((row, i: unknown) => i ? step : tickets.step(ready, {}));",
    "chooseLaw((x: unknown) => x ? ready : closed);",
    "const pick: (x: typeof ready) => typeof ready = (x: unknown) => x ? ready : closed; pick(ready);",
    "interface Check { (x: typeof ready): boolean } const check: Check = Boolean; check(ready);",
    "const check: { run(x: typeof ready): boolean } = { run: Boolean }; check.run(ready);",
    "const sink: (x: typeof ready) => void = truthy; sink(ready);",
    "function pick(x: typeof ready): typeof ready; function pick(x: unknown) { return x ? ready : closed; } pick(closed);",
    "const erase = <T>(x: T): unknown => x; if (erase(ready)) update(true);",
    "const keep = <T>(x: T) => x; const hide = keep<unknown>; if (hide(ready)) update(true);",
    "const hide = (...args: [typeof ready, unknown]) => !!args[1]; hide(ready, closed);",
    "const mixed: { flag: unknown, law: typeof ready } = both; if (mixed.flag) update(true);",
    "const ignore = (p: { flag: unknown, law: typeof ready }) => p.flag ? p.law : closed; ignore(both);",
    "const f = (x: unknown = closed) => x ? ready : closed; f();",
    "const f = ({ flag = ready }: {flag?: unknown}) => flag ? ready : closed; f({});",
    "class Box { flag: unknown = closed; } if (new Box().flag) update(true);",
    "class Query<T> { item?: T; test() { return !!this.item; } } const q = new Query<typeof ready>(); q.item = ready; q.test();",
    "interface Box { flag: typeof ready } const box: Box = { flag: ready }; Object.values(box).some(Boolean);",
    "interface Box { flag: typeof ready } const box: Box = { flag: ready }; if (Object.entries(box)[0]?.[1]) update(true);",
    "const xs: unknown[] = []; if (xs.concat(closed)[0]) update(true);",
    "const box = { get flag() { return ready; } }; JSON.stringify(box);",
    "for (const k in ready) update(Boolean(k));",
    "let mapper = map(not); mapper = map(Boolean); mapper(flags);",
    "const nested: { entry: { law: unknown }, flag: typeof ready } = { entry: { law: closed }, flag: ready }; if (nested.entry.law) update(true);",
    `const tagged = (s: TemplateStringsArray, ...xs: unknown[]) => true; ${label("closed").replace("= ", "= tagged")}`,
    "const take = (flags: unknown[]) => !!flags[0]; take(flags.slice());",
    "const infer = (v: unknown) => v ? ready : closed; chooseLaw(infer);",
    "class Guard { get test() { return ready; } } const guard = new Guard(); if (Object.values(guard)[0]) update(true);",
    "const erased = (x: unknown) => x ? ready : closed; flags.map(erased);",
    "const g = (p: { flag: unknown, law: typeof ready }) => p.flag ? p.law : closed; flags.map(() => g(both));",
    "const c = closed.type; if (c) update(true);",
    "const f = (...xs: unknown[]) => !!xs[0]; f(...flags);",
    "every(rows, (r: { closed: unknown; count: typeof count }) => r.closed ? ready : closed);",
    "function sink(cb: (x: typeof ready) => void) { cb(closed); } sink(Boolean);",
    "const show = (p: {flag: unknown; law: typeof ready}) => p.flag ? p.law : ready; [both].map(show);",
    "const choose = (f: (x: typeof ready) => typeof ready) => f(ready); choose((v: unknown) => v ? closed : ready);",
    "const write = (f: unknown) => ready; write(ready);",
    "const a = [closed,ready]; a[0] = ready;",
    "const b = {ready}; b.ready = closed;",
    "const choose = (v: unknown) => !!v; if (choose(ready)) update(true);",
    "const hidden: unknown = { closed } as const; if (hidden) update(true);",
    "const drop = (x: typeof ready,y: unknown) => y ? x : ready; drop(closed,closed);",
    "const get = () => closed; const f: () => unknown = get; if (f()) update(true);",
    "const keys = [ready]; if (keys) update(true);",
    "const both = { ready, closed }; const hidden: {ready: unknown, closed: typeof closed} = both;",
    "const mapper = (c: typeof ready, i: number) => c; flags.map(mapper);",
    "throw closed;",
  ];
  const cases = invalid.map((line) => `() => { ${line} };`);
  await Deno.writeTextFile(file, [...valid, ...cases].join("\n"));
  const found = await symbolicFindings([file]);
  expect(found).toEqual(
    invalid.map((_, index) =>
      expect.stringContaining(
        `${rel(file)}:${valid.length + index + 1} [native-expression]`,
      ),
    ),
  );
});

it("checks the bodies of imported rules beyond the declared source list", async () => {
  using dir = tempDir();
  const helper = join(dir.path, "helper.ts");
  const bridge = join(dir.path, "bridge.ts");
  const indirect = join(dir.path, "indirect.ts");
  const file = join(dir.path, "rule.ts");
  await Deno.writeTextFile(
    helper,
    `import { not, type Condition } from "#scripts/verify-models/symbolic.ts";
     export const safe = (flag: Condition) => not(flag);
     export const unsafe = (flag: Condition) => !flag ? flag : not(flag);
     export const generic = <T>(value: T) => !!value;`,
  );
  await Deno.writeTextFile(bridge, 'export * from "./helper.ts";');
  // A static import alone cannot test the dynamic and type-only edges.
  await Deno.writeTextFile(
    indirect,
    `type Flag = import("#scripts/verify-models/symbolic.ts").Condition;
     export const wrong = (flag: Flag) => Boolean(flag);`,
  );
  await Deno.writeTextFile(
    file,
    `import { safe, unsafe, generic } from "./bridge.ts";
     import { machine } from "#scripts/verify-models/symbolic.ts";
     const { closed } = machine({ closed: "Bool" }).state;
     safe(unsafe(closed));
     generic(closed);
     const { wrong } = await import("./indirect.ts");
     wrong(closed);`,
  );
  expect((await symbolicFindings([file])).toSorted()).toEqual([
    expect.stringContaining(`${rel(helper)}:3 [native-expression]`),
    expect.stringContaining(`${rel(indirect)}:2 [native-expression]`),
    expect.stringContaining(`${rel(file)}:5 [native-expression]`),
  ]);
});

it("accepts plain facts without a symbolic translator in the program", async () => {
  using dir = tempDir();
  const file = join(dir.path, "facts.ts");
  await Deno.writeTextFile(file, "export const ready = [false].some(Boolean);");
  expect(await symbolicFindings([file])).toEqual([]);
});
