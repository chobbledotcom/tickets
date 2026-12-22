import { assert } from "@std/assert";
import { firstDuplicateBy } from "#scripts/fp.ts";
import type { TlaRecordSchema } from "./data.ts";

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

/** A named set holds strings. A table also declares its record fields. */
export type DataSource = {
  readonly name: string;
  readonly schema?: TlaRecordSchema;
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
  distinct([modelName(name), ...blocks.flatMap((block) => block.symbols)]);
  const sources = new Map(
    blocks.flatMap(({ provides }) =>
      provides ? [[provides.name, provides] as const] : [],
    ),
  );
  for (const block of blocks) {
    for (const input of block.requires ?? []) {
      const source = sources.get(input.name);
      assert(source, `Undeclared data source: ${input.name}`);
      assert(
        sameSchema(source.schema, input.schema),
        `Wrong schema for ${input.name}`,
      );
    }
  }
  return [
    `---- MODULE ${name} ----`,
    `EXTENDS ${base}`,
    ...blocks.map((block) => block.text),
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
