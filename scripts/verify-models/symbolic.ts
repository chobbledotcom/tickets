import { assert } from "@std/assert";
import { associateWith } from "@std/collections/associate-with";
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
  checkFields,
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
type Assignments<Row extends TlaRecord> = {
  readonly [K in keyof Row]: Value<Row[K]>;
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
): Condition => {
  assert(scalarType(a) === scalarType(b), "Equality needs one type.");
  return {
    ...operation<boolean>("=", [a, b]),
    bounds: bound(a, b),
  };
};
const numeric =
  <Op extends ">" | "<=" | "+">(operator: Op) =>
  (a: Value<number>, b: Value<number>) => {
    assert(
      scalarType(a) === "Int" && scalarType(b) === "Int",
      "Expected integer operands.",
    );
    return operation<Op extends "+" ? number : boolean>(operator, [a, b]);
  };
export const gt = numeric(">");
export const lte = numeric("<=");
export const add = numeric("+");

const boundsOf = (test: Condition) => test.bounds ?? [];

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
      bounds: operator === "/\\" ? args.flatMap(boundsOf) : [],
    };
  };
export const and = connective("/\\");
export const or = connective("\\/");
export const implies: (a: Condition, b: Condition) => Condition =
  connective("=>");
export const not = (test: Condition) =>
  term<boolean>("Bool", (s) => `(~${source(test, s)})`, condition(test).inputs);
export const neq: typeof eq = (a, b) => not(eq(a, b));

const conjunction = (tests: Condition[]) => {
  assert(tests.length > 0, "Refuse an empty match.");
  if (tests.length === 1) return tests[0]!;
  const [first, second, ...rest] = tests;
  return and(first!, second!, ...rest);
};

export const matches = <Row extends TlaRecord>(
  row: { readonly [K in keyof Row]: Expression<Row[K]> },
  expected: Partial<Assignments<NoInfer<Row>>>,
): Condition => {
  checkFields(Object.keys(row), expected);
  return conjunction(
    Object.keys(expected).map((key) => eq(row[key]!, expected[key]!)),
  );
};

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
  assert(choices.length === 2, "Select needs two choices.");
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

const checkDomain = <T>(domain: Domain<T>) => {
  assert(
    typeof domain === "object" &&
      domain !== null &&
      Object.hasOwn(domain, members),
    "Expected a symbolic domain.",
  );
};

type ScalarDomain<T extends Scalar> = Domain<Expression<T>> & {
  readonly sort: TlaRecordSchema[string];
};

const scalarDomain = <T extends Scalar>(
  sort: TlaRecordSchema[string],
  source: Source,
  inputs: readonly Input[],
): ScalarDomain<T> => ({
  [members]: source,
  [project]: (name) => term<T>(sort, name),
  inputs,
  sort,
});

export const values = <T extends Scalar>(...items: Value<T>[] & Choices) =>
  scalarDomain<T>(
    choiceType(items),
    (s) => `{${items.map((item) => source(item, s)).join(", ")}}`,
    inputsOf(items),
  );
export const booleans = values(true, false);

export const names = (name: string) =>
  scalarDomain<string>("Str", () => name, [{ name: modelName(name) }]);

export const inSet = <T extends Scalar>(
  item: Value<T>,
  domain: ScalarDomain<T>,
): Condition => {
  checkDomain(domain);
  assert(scalarType(item) === domain.sort, "Membership needs one type.");
  return {
    ...term<boolean>(
      "Bool",
      (s) => `(${source(item, s)} \\in ${domain[members](s)})`,
      inputsOf([item, domain]),
    ),
    bounds: bound(item, domain),
  };
};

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
): ScalarDomain<U> => {
  checkDomain(domain);
  const item = Symbol();
  const filtered = Symbol();
  const test = condition(keep(domain[project](binding(item))));
  const field = value(domain[project](binding(filtered)));
  return scalarDomain<U>(
    scalarType(field),
    (scope) => {
      const inner = [...scope, item];
      const rows = `{bound${scope.length} \\in ${domain[members](scope)} : ${source(test, inner)}}`;
      // Reserve the filter name, but do not expose its variable to the projection.
      const projection = source(field, [...scope, Symbol(), filtered]);
      return `{${projection} : bound${inner.length} \\in ${rows}}`;
    },
    inputsOf([domain, test, field]),
  );
};

const quantify = <T, U extends Expression<unknown>>(
  operator: "\\E" | "\\A",
  domain: Domain<T>,
  rule: (item: T) => U,
) => {
  checkDomain(domain);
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

type Kind = "start" | "step";
type Relation<K extends Kind> = Expression<unknown> & {
  readonly kind: K;
  readonly owner: symbol;
};
const relation = <K extends Kind>(
  { kind, owner }: Pick<Relation<K>, "kind" | "owner">,
  body: Source,
  inputs: readonly Input[],
): Relation<K> => ({ kind, owner, ...term("Relation", body, inputs) });

const checkedRelation = <K extends Kind>(body: Relation<K>, kind?: K) => {
  assert(hasRenderer(body) && body.sort === "Relation", "Expected a relation.");
  if (kind) assert(body.kind === kind, `Expected a ${kind} relation.`);
  return body;
};

export const choose = <T, K extends Kind>(
  domain: Domain<T>,
  action: (item: T) => Relation<K>,
): Relation<K> => {
  const { body, inputs, text } = quantify("\\E", domain, (item) =>
    checkedRelation(action(item)),
  );
  return relation(body, text, inputs);
};

const columns = <S extends TlaRecordSchema>(
  fields: readonly string[],
  read: (field: string) => Expression<Scalar>,
): Columns<S> => associateWith(fields, (field) => read(field)) as Columns<S>;

/** The index and the row must stay separate so a law can detect a wrong lookup. */
export const facts = <S extends TlaRecordSchema>(table: string, spec: S) => {
  const name = modelName(table);
  const schema = { ...spec };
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
      const body = checkedRelation(
        action(bind(binding(row)), term("Int", binding(index))),
        "step",
      );
      return relation(
        body,
        (s) => {
          const i = `bound${s.length}`;
          return `(\\E ${i} \\in ${name}Indices : LET bound${s.length + 1} == ${name}At(${i}) IN ${body[render]([...s, index, row])})`;
        },
        [...inputs, ...body.inputs],
      );
    },
    inputs,
  };
};

const independent = (inputs: readonly Input[]) => {
  for (const input of inputs) {
    assert(!("owner" in input), `An initial value reads state: ${input.name}`);
  }
};

const canBind = ({ inputs }: Bound, ready: ReadonlySet<string>) =>
  inputs.every((input) => !("owner" in input) || ready.has(input.name));

/** Apalache reads Safety as an initial assignment. Only earlier bounds can supply a field. */
const checkBounds = (fields: readonly string[], bounds: readonly Bound[]) => {
  const ready = new Set<string>();
  for (const bound of bounds) {
    // single-assignment-ignore: track available fields in one pass
    if (canBind(bound, ready)) ready.add(bound.field);
  }
  const missing = fields.filter((field) => !ready.has(field));
  assert(missing.length === 0, `Missing domain: ${missing.join(", ")}`);
};

const domainOrder = (fields: readonly string[], bounds: readonly Bound[]) => {
  const all = new Set(fields);
  return iterateUntil(new Set<string>(), (ready) => {
    const missing = all.difference(ready);
    const resolved = bounds.filter((b) => canBind(b, ready));
    const next = ready.union(new Set(resolved.map((b) => b.field)));
    assert(
      next.size > ready.size,
      `Missing domain: ${[...missing].join(", ")}`,
    );
    return all.isSubsetOf(next)
      ? { done: true, value: [...next] }
      : { done: false, next };
  });
};

export const machine = <S extends TlaRecordSchema>(fieldsSpec: S) => {
  const schema = { ...fieldsSpec };
  const owner = Symbol();
  const checkInput = (input: Input): input is DataSource => {
    if (!("owner" in input)) return true;
    assert(input.owner === owner, `Unknown state field: ${input.name}`);
    return false;
  };
  const fields = fieldsOf(schema).map(modelName);
  const state = columns<S>(fields, (field) => ({
    ...term<Scalar>(schema[field]!, () => field, [{ name: field, owner }]),
    field,
  }));
  type Writes = Assignments<TlaFact<S>>;
  type Domains = { readonly [K in keyof S]: ScalarDomain<TlaFact<S>[K]> };
  const assign = <K extends Kind>(
    kind: K,
    updates: Partial<Writes>,
    tests: [] | [Condition],
  ): Relation<K> => {
    // Validation and later emission must read the same fields and values.
    const row = { ...updates };
    const frame = assignments(fields, row, kind === "step");
    const values = Object.keys(row).map((key) => {
      const value: Value<Scalar> | undefined = row[key];
      assert(typeof value !== "undefined", `Missing value: ${key}`);
      assert(scalarType(value) === schema[key], `Wrong type at ${key}`);
      return value;
    });
    const inputs = inputsOf(values);
    if (kind === "start") independent(inputs);
    return relation(
      { kind, owner },
      (s) => {
        const writes = frame((key) => source(row[key]!, s), true);
        return `(${[...tests.map((test) => source(test, s)), writes].join(" /\\ ")})`;
      },
      [...inputsOf(tests), ...inputs],
    );
  };
  return {
    domains: (spec: Domains) => {
      checkFields(fields, spec, "domain");
      const tests = associateWith(fields, (field) =>
        inSet(state[field]!, spec[field]!),
      );
      const bounds = Object.values(tests).flatMap(boundsOf);
      for (const { inputs } of bounds) {
        for (const input of inputs) checkInput(input);
      }
      const order = domainOrder(fields, bounds);
      return conjunction(order.map((key) => tests[key]!));
    },
    rules: ({
      start,
      safety,
      actions,
    }: {
      start: Relation<"start">;
      safety: Condition;
      actions: Readonly<Record<string, Relation<"step">>>;
    }) => {
      const events = Object.entries(actions);
      const steps = events.map(([, step]) => checkedRelation(step, "step"));
      assert(
        [checkedRelation(start, "start"), ...steps].every(
          (r) => r.owner === owner,
        ),
        "Wrong machine for a relation.",
      );
      independent(start.inputs);
      const bounds = boundsOf(condition(safety));
      const requires = inputsOf([start, safety, ...steps]).filter(checkInput);
      checkBounds(fields, bounds);
      return [
        modelBlock(
          schema,
          events.map(([name, step]) => [name, step[render]([])]),
          start[render]([]),
          safety[render]([]),
          requires,
        ),
      ];
    },
    start: (initial: Writes) => assign("start", initial, []),
    state,
    step: (when: Condition, write: Partial<Writes>) =>
      assign("step", write, [condition(when)]),
  };
};
