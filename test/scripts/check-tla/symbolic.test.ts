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
    'import { add, and, eq, every, not, select, values, type Value } from "#scripts/verify-models/symbolic.ts";',
    "const { closed, count } = tickets.state;",
    "const ready = eq(count, 0);",
    "const convert = Boolean;",
    "const empty = new Set;",
    "const step = tickets.step(and(not(closed), ready), { count: add(count, 1) });",
    "const guard = every(rows, row => eq(row.closed, closed));",
    "const limit = select(ready, 1, 2);",
    "const update = (fast: boolean) => fast ? ready : guard;",
    "const real = [{ closed: false, count: 3 }];",
    "real.some(row => !row.closed && row.count + 1 === 4);",
    "if (convert(real.length) || Math.max(0, real.length) > 1) update(true);",
    "type Expression = { type: boolean };",
    "const inspect = (value: Expression) => !value || value.type;",
    "function shadow(Boolean: (x: typeof closed) => void) { Boolean(closed); }",
    "let selected = ready; selected = closed;",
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
    "selected ||= guard;",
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
