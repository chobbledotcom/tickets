import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { typeFindings } from "#scripts/check-type-complexity/types.ts";
import { parseProgram } from "#scripts/parse-program.ts";

const validation = "src/shared/validation/sample.ts";
const rest = "src/shared/rest/fields.ts";
const database = "src/shared/db/select/tables.ts";

const findings = (source: string, file = "src/shared/sample.ts") =>
  typeFindings(file, parseProgram(file, source));

const issues = (source: string, file?: string) =>
  findings(source, file).map(
    ({ severity, rule, key }) => `${severity} ${rule} ${key}`,
  );

describe("exported Valibot pipelines", () => {
  it("reports the export that exposes the inferred pipeline, even with satisfies", () => {
    const source = `import * as schema from "valibot";
      export const Price = schema.pipe(amount, cents) satisfies PriceSchema;
      export const make = (n: number) => schema.optional(schema.pipe(input, min(n)));
      export function field() { return { create: schema.pipeAsync(input, check) }; }
      export default () => schema.pipe(input, trim);`;
    expect(issues(source, validation)).toEqual([
      "error valibot-pipeline Price",
      "error valibot-pipeline make",
      "error valibot-pipeline field",
      "error valibot-pipeline default",
    ]);
    expect(findings(source, validation)[0]?.start).toBe(
      source.indexOf("Price"),
    );
    expect(findings(source)).toEqual([]);
  });

  it("recognises named imports, local export clauses and default exports", () => {
    const source = `import { pipe as chain, pipeAsync, nullable } from "npm:valibot@1.4.1";
      const schema = chain(input, check);
      export { schema as publicSchema };
      const factory = function () { if (ok) return nullable(pipeAsync(a, b)); return; };
      export default factory;
      export const variant = ok => ok ? chain(a, b) : other;
      export const other = () => { return ok ? otherSchema : chain(a, b); };`;
    expect(issues(source, rest)).toEqual([
      "error valibot-pipeline schema",
      "error valibot-pipeline factory",
      "error valibot-pipeline variant",
      "error valibot-pipeline other",
    ]);
  });

  it("checks only the returned value, not a nested callback or a type import", () => {
    const source = `import type * as types from "valibot";
      import { type pipe as typeOnly, pipe } from "valibot";
      import * as local from "./other.ts";
      export const sample = () => ({ create: (pipe(a, b)) });
      export const ignore = (pipe: Other) => pipe(a, b);
      export const other = local.pipe(a, b);
      export const callback = () => { if (skip) return; return [a].map(() => pipe(a, b)); };
      export const bounded = pipe(a, b) as Schema;
      export const retained = pipe(a, b);
      const internal = pipe(a, b);
      export { type internal };`;
    expect(issues(source, rest)).toEqual([
      "error valibot-pipeline sample",
      "error valibot-pipeline retained",
    ]);
  });

  it("allows bounded exports, ordinary validation calls and unrelated names", () => {
    const source = `import * as v from "valibot";
      import { pipe } from "#fp";
      import { pipeAsync } from "unrelated";
      export const typed: Schema = v.pipe(a, b);
      export const create: Factory = () => v.pipe(a, b);
      export const withType = (): Schema => v.pipe(a, b);
      export function declared(): Schema { return v.pipeAsync(a, b); }
      export const parsed = (text: string) => v.parse(v.pipe(a, b), text);
      export const fromOptions = ({ text }: Options) => v.parse(v.pipe(a, b), text);
      export const options = v.picklist(["one", "two"]);
      export const fields = { ...base, entries: v.object(entries).entries };
      export const unrelated = pipe(a, b), other = pipeAsync(a, b);
      export const compute = () => { const inside = () => v.pipe(a, b); return use(inside); };
      export const shadow = (v: Library) => v.pipe(a, b);
      const local = v.pipe(a, b);
      export type { local };
      export { local as foreign } from "./other.ts";
      export const { token } = values;
      export let later: Schema;`;
    expect(findings(source, validation)).toEqual([]);
  });
});

describe("broad database types", () => {
  it("uses database imports and the first argument, not the local spelling", () => {
    const source = `import type { Write as Change } from "#db/write.ts";
      import type { Records } from "#shared/db/record-table.ts";
      import type { Node as ReadNode } from "#db/select/shape.ts";
      import type * as db from "./db/select/tables.ts";
      import type { TableName as All, TableWithId } from "#db/select/tables.ts";
      type A = Change<All>;
      interface B { records: Records<TableWithId>; }
      const all: ReadNode<db.TableName, Joins> = getNode();
      function rows(): db.RowOf<All>[] { return []; }
      type C = db.DecodedRowOf<db.TableWithId> | db.NewRowOf<All>;`;
    expect(issues(source)).toEqual([
      "error broad-table-type A:Write<TableName>",
      "error broad-table-type B:Records<TableWithId>",
      "error broad-table-type all:Node<TableName>",
      "error broad-table-type rows:RowOf<TableName>",
      "error broad-table-type C:DecodedRowOf<TableWithId>",
      "error broad-table-type C:NewRowOf<TableName>",
    ]);
    expect(findings(source)[0]?.start).toBe(source.indexOf("Change<All>"));
  });

  it("recognises declarations in the database but not lookalikes elsewhere", () => {
    const source = `export type TableName = "a" | "b";
      type RowOf<T> = { table: T };
      type Wide = RowOf<TableName>;`;
    expect(issues(source, database)).toEqual([
      "error broad-table-type Wide:RowOf<TableName>",
    ]);
    expect(findings(source)).toEqual([]);
  });

  it("keeps narrow arguments, registries, shadowed types and unrelated imports", () => {
    const source = `import type { TableName, RowOf, TableWithId } from "#db/select/tables.ts";
      import type { Write, Node } from "other";
      import type * as other from "./other.ts";
      type Row<T extends TableName> = RowOf<T>;
      type Shadow<TableName extends string> = RowOf<TableName>;
      type Registry = { [K in TableWithId]: RowOf<K> };
      type Ordinary = Record<TableName, RowOf<"tickets" | "orders">>;
      type Foreign = Write<TableName> | Node<TableWithId> | RowOf<other.TableName>;
      type Nested = other.db.Node<TableName>;
      type NoTable = RowOf<Extract<TableName, "orders">>;`;
    expect(findings(source)).toEqual([]);
  });
});

describe("generic type warnings", () => {
  it("warns on generic object wrappers and per-key Extract lookups", () => {
    const source = `type Query<Row> = Readonly<{ pick: <K extends keyof Row>(key: K) => Row[K] }>;
      type Batch<T> = Readonly<{ entries: Array<T> }>;
      type ByKind<U extends Event> = { [K in U["kind"]]: Extract<U, { kind: K }>["data"] };
      type Box<T> = Readonly<{ value: T }>;
      type Flags = Readonly<{ accepted: boolean }>;
      type Registry<K extends string> = Readonly<Record<K, Handler>>;
      type Values<T> = { [K in keyof T]: Extract<T[K], string> };
      type Single = Extract<Event, { kind: "change" }>;
      type Remap<U> = { [Item in U as Item["kind"]]: Item };`;
    expect(issues(source)).toEqual([
      "warning generic-readonly Query",
      "warning generic-readonly Batch",
      "warning mapped-extract ByKind",
    ]);
  });

  it("follows the key through a local Extract helper, but not a fixed lookup", () => {
    const source = `export type Kind<F, K> = Extract<F[number], { key: K }>["kind"];
      type ByColumn<F> = { [K in Keys<F> as Kind<F, K> extends Hidden ? never : K]: F };
      type Fixed<F> = { [K in Keys<F>]: Kind<F, "name"> };
      type Named<T> = Extract<T, { key: "name" }>;
      type Names<F> = { [K in keyof F]: Named<F[K]> };`;
    expect(issues(source)).toEqual(["warning mapped-extract ByColumn"]);
  });

  it("warns when a conditional tests each table, not on a registry or a single row", () => {
    const source = `import type { TableName, TableWithId, RowOf } from "./select/tables.ts";
      type WithId = { [N in TableName]: "id" extends keyof RowOf<N> ? N : never }[TableName];
      type With<C, Among extends TableWithId = TableWithId> = {
        [N in Among]: C extends keyof RowOf<N> ? N : never
      }[Among];
      type Selected = { [N in TableName as N extends Prefix ? N : never]: RowOf<N> };
      type Lookup = { [N in TableName]: Handle<N> };
      type Unrelated<T> = { [N in TableName]: T extends string ? N : never };
      type Columns<N extends TableName> = { [K in keyof RowOf<N>]: K extends string ? K : never };
      type Limited<T extends "one" | "two"> = { [K in T]: K extends A ? X : Y };`;
    expect(issues(source, "src/shared/db/records.ts")).toEqual([
      "warning table-sweep WithId",
      "warning table-sweep With",
      "warning table-sweep Selected",
    ]);
  });
});
