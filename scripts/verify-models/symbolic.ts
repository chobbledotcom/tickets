import { assert } from "@std/assert";
import { iterateUntil } from "#fp";
import {
  atom,
  atomType,
  type TlaFact,
  type TlaRecord,
  type TlaRecordSchema,
} from "./data.ts";
import {
  assignments,
  type DataSource,
  fieldsOf,
  modelBlock,
  modelName,
} from "./emission.ts";

/** A string in a rule is always a literal. A binding has its own private key. */
const render = Symbol("expression");
const project = Symbol("bound value");
const members = Symbol("domain");
type Source = (scope: readonly symbol[]) => string;
type Input = DataSource | { name: string; owner: symbol };
type Dependencies = { readonly inputs: readonly Input[] };
type Bound = { field: string; inputs: readonly Input[] };
type Expression<T> = Dependencies & {
  readonly [render]: Source;
  readonly sort: TlaRecordSchema[string] | "Relation";
  readonly field?: string;
  readonly bounds?: readonly Bound[];
  readonly type?: T;
};
type Scalar = TlaRecord[string];
export type Value<T extends Scalar> = T | Expression<T>;
export type Condition = Expression<boolean>;
export type Columns<S extends TlaRecordSchema> = {
  readonly [K in keyof S]: Expression<TlaFact<S>[K]>;
};
type Assignments<S extends TlaRecordSchema> = {
  readonly [K in keyof S]: Value<TlaFact<S>[K]>;
};

const inputsOf = (args: readonly (Scalar | Dependencies)[]) =>
  args.flatMap((arg) => (typeof arg === "object" ? arg.inputs : []));
const term = <T>(
  sort: Expression<T>["sort"],
  body: Source,
  inputs: readonly Input[] = [],
): Expression<T> => ({ [render]: body, inputs, sort });
const source = (value: Value<Scalar>, scope: readonly symbol[]): string =>
  typeof value === "object" ? value[render](scope) : atom(value, "expression");

const hasRenderer = (value: unknown) =>
  typeof value === "object" && value !== null && Object.hasOwn(value, render);

const scalarType = (value: Value<Scalar>) => {
  if (typeof value !== "object") return atomType(value);
  assert(
    hasRenderer(value) && value.sort !== "Relation",
    "Expected a symbolic scalar.",
  );
  return value.sort;
};

const condition = (value: Condition) => {
  assert(
    hasRenderer(value) && value.sort === "Bool",
    "Expected a symbolic condition.",
  );
  return value;
};

const operation = <T>(operator: string, args: readonly Value<Scalar>[]) =>
  term<T>(
    operator === "+" ? "Int" : "Bool",
    (scope) =>
      `(${args.map((arg) => source(arg, scope)).join(` ${operator} `)})`,
    inputsOf(args),
  );

const bound = (item: Value<Scalar>, domain: Scalar | Dependencies): Bound[] =>
  typeof item === "object" && item.field !== undefined
    ? [{ field: item.field, inputs: inputsOf([domain]) }]
    : [];

export const eq = <T extends Scalar>(
  a: Value<T>,
  b: Value<NoInfer<T>>,
): Condition => ({
  ...operation<boolean>("=", [a, b]),
  bounds: [...bound(a, b), ...bound(b, a)],
});
const numeric =
  <Op extends ">" | "<=" | "+">(operator: Op) =>
  (a: Value<number>, b: Value<number>) =>
    operation<Op extends "+" ? number : boolean>(operator, [a, b]);
export const gt = numeric(">");
export const lte = numeric("<=");
export const add = numeric("+");

const connective =
  (operator: "/\\" | "\\/" | "=>") =>
  (...args: [Condition, Condition, ...Condition[]]): Condition => {
    assert(args.length >= 2, "Expected at least two conditions.");
    assert(
      operator !== "=>" || args.length === 2,
      "Implication needs two conditions.",
    );
    return {
      ...operation<boolean>(operator, args.map(condition)),
      bounds: operator === "/\\" ? args.flatMap((arg) => arg.bounds ?? []) : [],
    };
  };
export const and = connective("/\\");
export const or = connective("\\/");
export const implies: (a: Condition, b: Condition) => Condition =
  connective("=>");
export const not = (test: Condition) =>
  term<boolean>("Bool", (s) => `(~${source(test, s)})`, condition(test).inputs);
export const stillPass = (previous: Condition, law: Condition) =>
  term<boolean>(
    "Bool",
    (s) => `ChecksStillPass(${source(previous, s)}, ${source(law, s)})`,
    inputsOf([condition(previous), condition(law)]),
  );

type Choices = Value<string>[] | Value<number>[] | Value<boolean>[];

const choiceType = (items: readonly Value<Scalar>[]) => {
  const first = items[0];
  assert(typeof first !== "undefined", "Refuse an empty choice.");
  const type = scalarType(first);
  assert(
    items.every((item) => scalarType(item) === type),
    "Choices need one type.",
  );
  return type;
};

export const select = <T extends Scalar>(
  test: Condition,
  ...choices: [Value<T>, Value<T>] & Choices
) => {
  const [yes, no] = choices;
  return term<T>(
    choiceType(choices),
    (s) =>
      `(IF ${source(test, s)} THEN ${source(yes, s)} ELSE ${source(no, s)})`,
    inputsOf([condition(test), yes, no]),
  );
};

type Domain<T> = Dependencies & {
  readonly [members]: Source;
  readonly [project]: (name: Source) => T;
};

const scalarBinding =
  <T extends Scalar>(type: TlaRecordSchema[string]) =>
  (name: Source) =>
    term<T>(type, name);

export const values = <T extends Scalar>(
  ...items: Value<T>[] & Choices
): Domain<Expression<T>> => ({
  [members]: (s) => `{${items.map((item) => source(item, s)).join(", ")}}`,
  [project]: scalarBinding<T>(choiceType(items)),
  inputs: inputsOf(items),
});

export const names = (name: string): Domain<Expression<string>> => ({
  [members]: () => name,
  [project]: scalarBinding<string>("Str"),
  inputs: [{ name: modelName(name) }],
});
export const inSet = <T extends Scalar>(
  item: Value<T>,
  domain: Domain<Expression<T>>,
): Condition => ({
  ...term<boolean>(
    "Bool",
    (s) => `(${source(item, s)} \\in ${domain[members](s)})`,
    inputsOf([item, domain]),
  ),
  bounds: bound(item, domain),
});

/** Use the position of this binding, not the depth of the reference to it. */
const binding =
  (id: symbol): Source =>
  (scope) => {
    const position = scope.indexOf(id);
    assert(position >= 0, "A bound value escaped its scope.");
    return `bound${position}`;
  };

export const matchingValues = <T, U extends Scalar>(
  domain: Domain<T>,
  keep: (row: T) => Condition,
  value: (row: T) => Value<U>,
): Domain<Expression<U>> => {
  const item = Symbol();
  const filtered = Symbol();
  const test = condition(keep(domain[project](binding(item))));
  const field = value(domain[project](binding(filtered)));
  return {
    [members]: (scope) => {
      const inner = [...scope, item];
      const rows = `{bound${scope.length} \\in ${domain[members](scope)} : ${source(test, inner)}}`;
      // Reserve the filter name, but do not expose its variable to the projection.
      const projection = source(field, [...scope, Symbol(), filtered]);
      return `{${projection} : bound${inner.length} \\in ${rows}}`;
    },
    [project]: scalarBinding<U>(scalarType(field)),
    inputs: inputsOf([domain, test, field]),
  };
};

const quantify = <T, U extends Expression<unknown>>(
  operator: "\\E" | "\\A",
  domain: Domain<T>,
  rule: (item: T) => U,
) => {
  const id = Symbol();
  const body = rule(domain[project](binding(id)));
  const text: Source = (s) =>
    `(${operator} bound${s.length} \\in ${domain[members](s)} : ${body[render]([...s, id])})`;
  return { body, inputs: inputsOf([domain, body]), text };
};

const predicate =
  (operator: "\\E" | "\\A") =>
  <T>(domain: Domain<T>, rule: (item: T) => Condition): Condition => {
    const { text, inputs } = quantify(operator, domain, (item) =>
      condition(rule(item)),
    );
    return term<boolean>("Bool", text, inputs);
  };
export const some = predicate("\\E");
export const every = predicate("\\A");

type Relation<K extends "start" | "step"> = Expression<{ kind: K }> & {
  readonly owner: symbol;
};
export const choose = <T, K extends "start" | "step">(
  domain: Domain<T>,
  action: (item: T) => Relation<K>,
): Relation<K> => {
  const { body, inputs, text } = quantify("\\E", domain, action);
  return { owner: body.owner, ...term<{ kind: K }>("Relation", text, inputs) };
};

const columns = <S extends TlaRecordSchema>(
  fields: readonly string[],
  read: (field: string) => Expression<Scalar>,
): Columns<S> =>
  Object.fromEntries(fields.map((field) => [field, read(field)])) as Columns<S>;

/** The index and the row must stay separate so a law can detect a wrong lookup. */
export const facts = <S extends TlaRecordSchema>(table: string, schema: S) => {
  const name = modelName(table);
  const fields = fieldsOf(schema);
  const inputs = [{ name, schema }];
  const bind = (row: Source) =>
    columns<S>(fields, (field) =>
      term(schema[field]!, (s) => `${row(s)}.${field}`),
    );
  return {
    [project]: bind,
    [members]: () => name,
    count: term<number>("Int", () => `${name}Count`, inputs),
    indexed: (
      action: (row: Columns<S>, index: Expression<number>) => Relation<"step">,
    ): Relation<"step"> => {
      const index = Symbol();
      const row = Symbol();
      const body = action(bind(binding(row)), term("Int", binding(index)));
      return {
        ...body,
        ...term<{ kind: "step" }>(
          "Relation",
          (s) => {
            const i = `bound${s.length}`;
            return `(\\E ${i} \\in ${name}Indices : LET bound${s.length + 1} == ${name}At(${i}) IN ${body[render]([...s, index, row])})`;
          },
          [...inputs, ...body.inputs],
        ),
      };
    },
    inputs,
  };
};

const independent = (inputs: readonly Input[]) => {
  for (const input of inputs) {
    assert(!("owner" in input), `An initial value reads state: ${input.name}`);
  }
};

/** A domain can depend on another bounded field, but not on itself in a cycle. */
const checkDomains = (fields: readonly string[], safety: Condition) => {
  const bounds = condition(safety).bounds ?? [];
  iterateUntil(fields, (missing) => {
    const rest = missing.filter(
      (field) =>
        !bounds.some(
          (b) =>
            b.field === field &&
            b.inputs.every(
              (input) => !("owner" in input) || !missing.includes(input.name),
            ),
        ),
    );
    assert(rest.length < missing.length, `Missing domain: ${rest.join(", ")}`);
    return rest.length === 0
      ? { done: true, value: undefined }
      : { done: false, next: rest };
  });
};

export const machine = <S extends TlaRecordSchema>(schema: S) => {
  const owner = Symbol();
  const fields = fieldsOf(schema).map(modelName);
  const state = columns<S>(fields, (field) => ({
    ...term<Scalar>(schema[field]!, () => field, [{ name: field, owner }]),
    field,
  }));
  const assign = <K extends "start" | "step">(
    kind: K,
    row: Partial<Assignments<S>>,
    tests: [] | [Condition],
  ): Relation<K> => {
    const frame = assignments(fields, row, kind === "step");
    const values = Object.keys(row).map((key) => {
      const value: Value<Scalar> | undefined = row[key];
      assert(typeof value !== "undefined", `Missing value: ${key}`);
      assert(scalarType(value) === schema[key], `Wrong type at ${key}`);
      return value;
    });
    const inputs = inputsOf(values);
    if (kind === "start") independent(inputs);
    return {
      owner,
      ...term<{ kind: K }>(
        "Relation",
        (s) => {
          const writes = frame((key) => source(row[key]!, s), true);
          return `(${[...tests.map((test) => source(test, s)), writes].join(" /\\ ")})`;
        },
        [...inputsOf(tests), ...inputs],
      ),
    };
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
    }) => {
      const steps = Object.values(actions);
      assert(
        [start, ...steps].every((r) => r.owner === owner),
        "Wrong machine for a relation.",
      );
      independent(start.inputs);
      checkDomains(fields, safety);
      const inputs = inputsOf([start, safety, ...steps]);
      const requires = inputs.filter((input): input is DataSource => {
        if (!("owner" in input)) return true;
        assert(input.owner === owner, `Unknown state field: ${input.name}`);
        return false;
      });
      const events = Object.entries(actions).map(
        ([name, step]) => [name, step[render]([])] as const,
      );
      return [
        modelBlock(
          schema,
          events,
          start[render]([]),
          safety[render]([]),
          requires,
        ),
      ];
    },
    start: (initial: Assignments<S>) => assign("start", initial, []),
    state,
    step: (when: Condition, write: Partial<Assignments<S>>) =>
      assign("step", write, [condition(when)]),
  };
};
