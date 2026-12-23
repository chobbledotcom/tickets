import { assert } from "@std/assert";
import { chunk, iterateUntil } from "#fp";
import { firstDuplicateBy } from "#scripts/fp.ts";
import type { Table, TlaRecordSchema } from "./data.ts";

export const RECORD_PAGE_SIZE = 32;

// TLA keywords, built-ins and operators from the modules that the models extend.
const reserved = new Set(
  `ACTION ASSUME ASSUMPTION AXIOM BOOLEAN BY CASE CHOOSE CONSTANT CONSTANTS
   COROLLARY DEF DEFS DEFINE DOMAIN ELSE ENABLED EXCEPT EXTENDS FALSE HAVE HIDE IF
   IN INSTANCE LAMBDA LEMMA LET LOCAL MODULE NEW OBVIOUS OMITTED ONLY OTHER
   PICK PROOF PROPOSITION PROVE QED RECURSIVE STATE STRING SUBSET SUFFICES
   TAKE TEMPORAL THEN THEOREM TRUE UNCHANGED UNION USE VARIABLE VARIABLES
   WITH WITNESS
   ModelRules ChecksStillPass Integers Naturals Nat Int FiniteSets IsFiniteSet
   Cardinality Sequences Seq Len BoundedSeq Append Head Tail SubSeq SelectSeq
   Apalache ApaFoldSet ApaFoldSeqLeft ApaRepeat ApaMkSeq ApaFunAsSeq
   ApaSetAsFun ApaSkolem ApaExpand ApaConstCardinality ApaGen Guess SetAsFun
   Skolem Expand ConstCardinality Gen FoldSet FoldSeqLeft MkSeq Repeat FunAsSeq`.split(
    /\s+/,
  ),
);

const fixed = new Set(
  "Advance Allowed InDomain Init InitialValues index Next Safety State".split(
    " ",
  ),
);

export const isIdentifier = (name: string): boolean =>
  /^[A-Za-z][A-Za-z0-9_]*$/.test(name) &&
  !/^(?:bound\d|[WS]F_)/.test(name) &&
  !reserved.has(name);

const identifier = (name: string): string => {
  assert(isIdentifier(name), `Invalid identifier: ${name}`);
  return name;
};

export const isModelName = (name: string) =>
  !fixed.has(name) && isIdentifier(name);

/** A record label has local scope. A definition shares the module namespace. */
export const modelName = (name: string): string => {
  assert(!fixed.has(name), `Conflicting model name: ${name}`);
  return identifier(name);
};

export const fieldsOf = (schema: TlaRecordSchema): string[] => {
  const fields = Object.keys(schema);
  assert(fields.length > 0, "Refuse an empty schema.");
  for (const field of fields) {
    identifier(field);
    assert(
      ["Bool", "Int", "Str"].includes(schema[field]!),
      `Unknown type for ${field}`,
    );
  }
  return fields;
};

const distinct = (names: readonly string[]) => {
  const duplicate = firstDuplicateBy((name: string) => name)(names);
  if (duplicate !== undefined) {
    throw new Error(`Conflicting model names: ${duplicate}`);
  }
};

export type Input = DataSource | { name: string; owner: symbol };
export type Bound = { field: string; inputs: readonly Input[] };

export const independent = (inputs: readonly Input[]) => {
  for (const input of inputs) {
    assert(!("owner" in input), `An initial value reads state: ${input.name}`);
  }
};

const canBind = ({ inputs }: Bound, ready: ReadonlySet<string>) =>
  inputs.every((input) => !("owner" in input) || ready.has(input.name));

type DomainCheck<T> = (
  fields: readonly string[],
  bounds: readonly Bound[],
) => T;

/** Apalache reads Safety as an initial assignment. Only earlier bounds can supply a field. */
export const checkBounds: DomainCheck<void> = (fields, bounds) => {
  const ready = new Set<string>();
  for (const bound of bounds) {
    // single-assignment-ignore: track available fields in one pass
    if (canBind(bound, ready)) ready.add(bound.field);
  }
  const missing = fields.filter((field) => !ready.has(field));
  assert(missing.length === 0, `Missing domain: ${missing.join(", ")}`);
};

export const domainOrder: DomainCheck<string[]> = (fields, bounds) => {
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

/** A named set holds strings. A table also declares its record fields. */
export type DataSource = {
  readonly name: string;
  readonly schema?: TlaRecordSchema;
  readonly rows?: readonly string[];
  readonly generated?: {
    readonly symbols: readonly string[];
    readonly text: string;
  };
};

export type Definition = {
  readonly text: string;
  readonly symbols: readonly string[];
  readonly provides?: DataSource;
  readonly requires?: readonly DataSource[];
};

const sameSchema = (a?: TlaRecordSchema, b?: TlaRecordSchema): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key, type]) => b[key] === type));

export const emitModule = (
  name: string,
  base: "ModelRules" | "Apalache, Integers",
  blocks: readonly Definition[],
): string => {
  const derived = new Map(
    blocks.flatMap((block) =>
      (block.requires ?? []).flatMap((input) =>
        input.generated ? [[input.name, input.generated] as const] : [],
      ),
    ),
  );
  distinct([
    modelName(name),
    ...blocks.flatMap((block) => block.symbols),
    ...Array.from(derived.values()).flatMap((block) => block.symbols),
  ]);
  const sources = new Map(
    blocks.flatMap(({ provides }) =>
      provides ? [[provides.name, provides] as const] : [],
    ),
  );
  for (const block of blocks) {
    for (const input of block.requires ?? []) {
      if (input.generated) continue;
      const source = sources.get(input.name);
      assert(source, `Undeclared data source: ${input.name}`);
      assert(
        sameSchema(source.schema, input.schema),
        `Wrong schema for ${input.name}`,
      );
      if (input.rows) {
        assert(source.rows === input.rows, `Different table for ${input.name}`);
      }
    }
  }
  return [
    `---- MODULE ${name} ----`,
    `EXTENDS ${base}`,
    ...blocks.filter((block) => block.provides).map((block) => block.text),
    ...Array.from(derived.values(), (block) => block.text),
    ...blocks.filter((block) => !block.provides).map((block) => block.text),
    "====\n",
  ].join("\n");
};

export const checkFields = (
  fields: readonly string[],
  row: object,
  required?: string,
) => {
  for (const field of Object.keys(row)) {
    assert(fields.includes(field), `Unknown field: ${field}`);
  }
  if (required) {
    for (const field of fields) {
      assert(Object.hasOwn(row, field), `Missing ${required}: ${field}`);
    }
  }
};

/** Reference the row definitions directly. A variable lookup inside the
 * universal check makes Apalache expand both full tables for each index. */
export const orderedRows = (
  actual: Table<TlaRecordSchema>["provides"],
  expected: Table<TlaRecordSchema>["provides"],
) => {
  const keys = fieldsOf(expected.schema);
  for (const key of keys) {
    assert(
      actual.schema[key] === expected.schema[key],
      `Expected the same type for ${actual.name}.${key} and ${expected.name}.${key}.`,
    );
  }
  const name = `Pairs${actual.name.length}_${actual.name}_${expected.name}`;
  const pairs = Array.from(
    { length: Math.min(actual.rows.length, expected.rows.length) },
    (_, index) =>
      `[actual |-> ${actual.rows[index]}, expected |-> ${expected.rows[index]}]`,
  );
  const pages = chunk(RECORD_PAGE_SIZE)(pairs);
  const parts = pages.map((_, i) => `${name}Part${i}`);
  const type = `\\* @type: Set({ actual: ${actual.alias}, expected: ${expected.alias} });`;
  const generated = {
    symbols: [...parts, name],
    text: [
      ...pages.map(
        (page, index) => `${type}\n${parts[index]} == {${page.join(", ")}}`,
      ),
      `${type}\n${name} == ${parts.length === 0 ? "{}" : parts.join(" \\cup ")}`,
    ].join("\n"),
  };
  const compare = (scope: readonly symbol[]) => {
    const pair = `bound${scope.length}`;
    const left = `bound${scope.length + 1}`;
    const right = `bound${scope.length + 2}`;
    const tests = keys.map((key) => `(${left}.${key} = ${right}.${key})`);
    const body = `LET ${left} == ${pair}.actual IN LET ${right} == ${pair}.expected IN (${tests.join(" /\\ ")})`;
    return `((${actual.name}Count = ${expected.name}Count) /\\ (\\A ${pair} \\in ${name} : ${body}))`;
  };
  return { compare, inputs: [actual, expected, { generated, name }] };
};

/** A start must set all fields. A step must preserve each omitted field. */
export const assignments = (
  fields: readonly string[],
  row: object,
  next: boolean,
) => {
  checkFields(fields, row, next ? undefined : "initial value");
  return (value: (field: string) => string, grouped: boolean): string =>
    fields
      .map((field) => {
        const rhs = Object.hasOwn(row, field) ? value(field) : field;
        const assignment = `${field}${next ? "'" : ""} := ${rhs}`;
        return grouped ? `(${assignment})` : assignment;
      })
      .join(" /\\ ");
};

export const modelBlock = (
  schema: TlaRecordSchema,
  actions: readonly (readonly [string, string])[],
  initial: string,
  allowed: string,
  requires: readonly DataSource[],
  domain?: string,
): Definition => {
  const fields = fieldsOf(schema).map(modelName);
  const events = actions.map(([name]) => modelName(name));
  assert(events.length > 0, "No actions.");
  const symbols = [...fields, ...events, ...fixed];
  distinct([...symbols, ...new Set(requires.map((input) => input.name))]);
  const declarations = fields.map(
    (key) => `  \\* @type: ${schema[key]};\n  ${key}`,
  );
  const state = `State == <<${fields.join(", ")}>>`;
  const start = `InitialValues == ${initial}`;
  const finite = domain !== undefined;
  const advance = events.join(" \\/ ");
  return {
    requires,
    symbols,
    text: [
      `VARIABLES\n${declarations.join(",\n")}`,
      ...(finite ? [start, state, `InDomain == ${domain}`] : [state, start]),
      `Allowed == ${allowed}`,
      ...actions.map(
        ([name, body]) => `${name} ==${finite ? "\n" : " "}${body}`,
      ),
      `Advance == ${finite ? advance : `(${advance})`}`,
    ].join("\n"),
  };
};
