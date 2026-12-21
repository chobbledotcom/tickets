import { assert } from "@std/assert";
import {
  atom,
  type TlaFact,
  type TlaRecord,
  type TlaRecordSchema,
} from "./data.ts";

/** The key stays private. A string in a rule is always a literal. */
const render = Symbol("expression");
const project = Symbol("bound value");
const members = Symbol("domain");
type Expression<T> = {
  readonly [render]: (depth: number) => string;
  readonly type?: T;
};
type Scalar = TlaRecord[string];
export type Value<T extends Scalar> = T | Expression<T>;
type Condition = Value<boolean>;
export type Columns<S extends TlaRecordSchema> = {
  readonly [K in keyof S]: Expression<TlaFact<S>[K]>;
};
type Assignments<S extends TlaRecordSchema> = {
  readonly [K in keyof S]: Value<TlaFact<S>[K]>;
};

export const identifier = (name: string): string => {
  assert(
    /^[A-Za-z][A-Za-z0-9_]*$/.test(name) && !/^bound\d/.test(name),
    `Invalid identifier: ${name}`,
  );
  return name;
};

const term = <T>(body: Expression<T>[typeof render]): Expression<T> => ({
  [render]: body,
});
const reference = <T>(text: string) => term<T>(() => text);
const source = (value: Value<Scalar>, depth: number): string =>
  typeof value === "object" ? value[render](depth) : atom(value, "expression");

const columns = <S extends TlaRecordSchema>(
  schema: S,
  prefix: string,
): Columns<S> =>
  Object.fromEntries(
    Object.keys(schema).map((field) => [
      field,
      reference(`${prefix}${identifier(field)}`),
    ]),
  ) as Columns<S>;

const operation = <T>(operator: string, args: readonly Value<Scalar>[]) =>
  term<T>(
    (depth) =>
      `(${args.map((arg) => source(arg, depth)).join(` ${operator} `)})`,
  );

export const eq = <T extends Scalar>(a: Value<T>, b: Value<NoInfer<T>>) =>
  operation<boolean>("=", [a, b]);
const numeric =
  <Op extends ">" | "<=" | "+">(operator: Op) =>
  (a: Value<number>, b: Value<number>) =>
    operation<Op extends "+" ? number : boolean>(operator, [a, b]);
export const gt = numeric(">");
export const lte = numeric("<=");
export const add = numeric("+");

const connective =
  (operator: "/\\" | "\\/") =>
  (...args: [Condition, Condition, ...Condition[]]) =>
    operation<boolean>(operator, args);
export const and = connective("/\\");
export const or = connective("\\/");
export const implies = (a: Condition, b: Condition) =>
  operation<boolean>("=>", [a, b]);
export const not = (condition: Condition) =>
  term<boolean>((d) => `(~${source(condition, d)})`);
export const stillPass = (previous: Condition, law: Condition) =>
  term<boolean>(
    (d) => `ChecksStillPass(${source(previous, d)}, ${source(law, d)})`,
  );
export const select = <T extends Scalar>(
  condition: Condition,
  yes: Value<T>,
  no: Value<T>,
) =>
  term<T>(
    (d) =>
      `(IF ${source(condition, d)} THEN ${source(yes, d)} ELSE ${source(no, d)})`,
  );

/** A bound name has the depth of its quantifier, not the name of its table. */
type Domain<T> = {
  readonly [members]: (depth: number) => string;
  readonly [project]: (name: string) => T;
};

export const values = <T extends Scalar>(
  ...items: Value<T>[]
): Domain<Expression<T>> => {
  assert(items.length > 0, "Refuse an empty choice.");
  return {
    [members]: (depth) =>
      `{${items.map((item) => source(item, depth)).join(", ")}}`,
    [project]: reference<T>,
  };
};

export const names = (name: string): Domain<Expression<string>> => ({
  [members]: () => identifier(name),
  [project]: reference<string>,
});
export const inSet = <T extends Scalar>(
  item: Value<T>,
  domain: Domain<Expression<T>>,
) => term<boolean>((d) => `(${source(item, d)} \\in ${domain[members](d)})`);

/** A state variable needs an explicit domain even if a later law narrows it. */
export const matchingValues = <T, U extends Scalar>(
  domain: Domain<T>,
  keep: (row: T) => Condition,
  value: (row: T) => Value<U>,
): Domain<Expression<U>> => ({
  [members]: (depth) => {
    const item = `bound${depth}`;
    const filtered = `bound${depth + 1}`;
    const test = source(keep(domain[project](item)), depth + 1);
    const field = source(value(domain[project](filtered)), depth + 2);
    return `{${field} : ${filtered} \\in {${item} \\in ${domain[members](depth)} : ${test}}}`;
  },
  [project]: reference<U>,
});

const quantify =
  (operator: "\\E" | "\\A") =>
  <T>(domain: Domain<T>, rule: (item: T) => Condition) =>
    term<boolean>((depth) => {
      const name = `bound${depth}`;
      const body = rule(domain[project](name));
      return `(${operator} ${name} \\in ${domain[members](depth)} : ${source(body, depth + 1)})`;
    });
export const some = quantify("\\E");
export const every = quantify("\\A");

/** Starts must assign all fields. Steps preserve any field that they omit. */
type Relation<Kind extends "start" | "step"> = Expression<{ kind: Kind }>;
export const choose = <T, K extends "start" | "step">(
  domain: Domain<T>,
  action: (item: T) => Relation<K>,
) =>
  term<{ kind: K }>((depth) => {
    const name = `bound${depth}`;
    const body = action(domain[project](name));
    return `(\\E ${name} \\in ${domain[members](depth)} : ${body[render](depth + 1)})`;
  });

/** The index ranges over the same paged rows as the set. Keep both the
 * index and the row so the law can detect a wrong lookup. */
export const facts = <S extends TlaRecordSchema>(table: string, schema: S) => {
  const name = identifier(table);
  const bind = (row: string) => columns(schema, `${row}.`);
  return {
    [project]: bind,
    [members]: () => name,
    count: reference<number>(`${name}Count`),
    indexed: (
      action: (row: Columns<S>, index: Expression<number>) => Relation<"step">,
    ) =>
      term<{ kind: "step" }>((depth) => {
        const index = `bound${depth}`;
        const row = `bound${depth + 1}`;
        const body = action(bind(row), reference(index));
        return `(\\E ${index} \\in ${name}Indices : LET ${row} == ${name}At(${index}) IN ${body[render](depth + 2)})`;
      }),
  };
};

export const machine = <S extends TlaRecordSchema>(schema: S) => {
  const state = columns(schema, "");
  const fields = Object.keys(schema);
  const assign = (write: Partial<Assignments<S>>, next: boolean) => {
    for (const key of Object.keys(write))
      assert(Object.hasOwn(state, key), `Unknown field: ${key}`);
    assert(
      next || Object.keys(write).length === fields.length,
      "Missing initial field.",
    );
    return (depth: number) =>
      fields
        .map((key) => {
          const value = source(write[key] ?? state[key]!, depth);
          return `(${key}${next ? "'" : ""} := ${value})`;
        })
        .join(" /\\ ");
  };
  return {
    rules: ({
      start,
      safety,
      actions,
    }: {
      start: Relation<"start">;
      safety: Condition;
      actions: Readonly<Record<string, Relation<"step">>>;
    }): string[] => {
      const events = Object.keys(actions).map(identifier);
      assert(events.length > 0, "No actions.");
      const symbols = [
        ...fields,
        ...events,
        "State",
        "Allowed",
        "InitialValues",
        "Advance",
        "Init",
        "Next",
        "Safety",
      ];
      assert(
        new Set(symbols).size === symbols.length,
        "Conflicting model names.",
      );
      const declarations = fields.map(
        (key) => `  \\* @type: ${schema[key]};\n  ${key}`,
      );
      return [
        `VARIABLES\n${declarations.join(",\n")}`,
        `State == <<${fields.join(", ")}>>`,
        `InitialValues == ${start[render](0)}`,
        `Allowed == ${source(safety, 0)}`,
        ...events.map((name) => `${name} == ${actions[name]![render](0)}`),
        `Advance == (${events.join(" \\/ ")})`,
      ];
    },
    start: (initial: Assignments<S>) => {
      const writes = assign(initial, false);
      return term<{ kind: "start" }>((depth) => `(${writes(depth)})`);
    },
    state,
    step: (when: Condition, write: Partial<Assignments<S>>) => {
      const writes = assign(write, true);
      return term<{ kind: "step" }>(
        (depth) => `(${source(when, depth)} /\\ ${writes(depth)})`,
      );
    },
  };
};
