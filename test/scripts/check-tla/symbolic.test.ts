import { expect } from "@std/expect";
import { join } from "@std/path";
import { it } from "@std/testing/bdd";
import { symbolicFindings } from "#scripts/check-tla/symbolic.ts";
import { rel } from "#scripts/project-root.ts";
import { tempDir } from "#test-utils/files.ts";
import { expectSymbolicCases, labelExpression } from "./symbolic-fixture.ts";

it("rejects native operators, control flow, and unchecked callbacks on model expressions", async () => {
  await expectSymbolicCases([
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
    labelExpression("count"),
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
  ]);
});

it("checks the bodies of imported rules beyond the declared source list", async () => {
  using dir = tempDir();
  const helper = join(dir.path, "helper.ts");
  const bridge = join(dir.path, "bridge.ts");
  const indirect = join(dir.path, "indirect.ts");
  const file = join(dir.path, "rule.ts");
  await Deno.writeTextFile(
    helper,
    `import { not, type Condition } from "#scripts/verify-models/compiler/symbolic.ts";
     export const safe = (flag: Condition) => not(flag);
     export const unsafe = (flag: Condition) => !flag ? flag : not(flag);
     export const generic = <T>(value: T) => !!value;`,
  );
  await Deno.writeTextFile(bridge, 'export * from "./helper.ts";');
  // A static import alone cannot test the dynamic and type-only edges.
  await Deno.writeTextFile(
    indirect,
    `type Flag = import("#scripts/verify-models/compiler/symbolic.ts").Condition;
     export const wrong = (flag: Flag) => Boolean(flag);`,
  );
  await Deno.writeTextFile(
    file,
    `import { safe, unsafe, generic } from "./bridge.ts";
     import { machine } from "#scripts/verify-models/compiler/symbolic.ts";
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
