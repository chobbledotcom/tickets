import { assert } from "@std/assert";
import * as v from "valibot";
import { chunk, unique } from "#fp";
import { parseOrThrow } from "#shared/validation/parse.ts";
import {
  type Definition,
  emitModule,
  fieldsOf,
  modelName,
} from "./emission.ts";

const scalars = {
  Bool: v.boolean(),
  Int: v.pipe(v.number(), v.safeInteger("Expected a safe integer.")),
  // JSON also emits backspace and Unicode escapes. TLA does not read them.
  Str: v.pipe(
    v.string(),
    v.check((s) => !/(?![\t\n\f\r])[\p{Cc}\p{Cs}]/u.test(s)),
  ),
};
export const tlaScalar = v.union([scalars.Bool, scalars.Int, scalars.Str]);
type TlaAtom = v.InferOutput<typeof tlaScalar>;
type FieldValues = {
  [K in keyof typeof scalars]: v.InferOutput<(typeof scalars)[K]>;
};

export type TlaRecord = Readonly<Record<string, TlaAtom>>;
export type TlaRecordSchema = Readonly<Record<string, keyof FieldValues>>;
export type TlaFact<Schema extends TlaRecordSchema> = {
  readonly [Field in keyof Schema]: FieldValues[Schema[Field]];
};

export type ModelDataSource = () => Promise<string>;

export const modelDataFor =
  (moduleFor: () => string): ModelDataSource =>
  async () =>
    moduleFor();

type Victim<Fact> = [
  facts: readonly Fact[],
  isVictim: (fact: Fact) => boolean,
  missingMessage: string,
];

/** Select one observation before the table discards equal rows. */
const victimIndex = <Fact>(
  ...[facts, isVictim, missingMessage]: Victim<Fact>
): number => {
  const index = facts.findIndex((fact) => isVictim(fact));
  assert(index >= 0, missingMessage);
  assert(
    !facts.some((fact, i) => i > index && isVictim(fact)),
    "Multiple facts match the negative control.",
  );
  return index;
};

export const corruptOneFact = <Fact>(
  ...[facts, isVictim, missingMessage, corrupt]: [
    ...Victim<Fact>,
    corrupt: (Partial<NoInfer<Fact>> & object) | ((fact: Fact) => Fact),
  ]
): readonly Fact[] => {
  const index = victimIndex(facts, isVictim, missingMessage);
  const fact = facts[index]!;
  const changed =
    typeof corrupt === "function" ? corrupt(fact) : { ...fact, ...corrupt };
  return facts.with(index, changed);
};

export const removeOneFact = <Fact>(...victim: Victim<Fact>): readonly Fact[] =>
  victim[0].toSpliced(victimIndex(...victim), 1);

export const atomType = (
  value: TlaAtom,
  field = "expression",
  type: keyof FieldValues = typeof value === "boolean"
    ? "Bool"
    : typeof value === "number"
      ? "Int"
      : "Str",
) => {
  parseOrThrow(
    scalars[type],
    value,
    ([issue]) => new Error(`Invalid TLA scalar at ${field}: ${issue.message}`),
  );
  return type;
};

export const atom = (
  value: TlaAtom,
  field: string,
  expected?: keyof FieldValues,
): string => {
  atomType(value, field, expected);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return JSON.stringify(value);
};

export const tlaSet = (
  name: string,
  values: readonly string[],
): Definition => ({
  provides: { name: modelName(name) },
  symbols: [name],
  text: `\\* @type: Set(Str);\n${name} == {${values.map((value) => atom(value, "set member", "Str")).join(", ")}}`,
});

const record = (
  row: TlaRecord,
  name: string,
  schema: TlaRecordSchema,
  fields: readonly string[],
): string => {
  for (const field of Object.keys(row)) {
    assert(Object.hasOwn(schema, field), `Unknown field: ${name}.${field}`);
  }
  const pairs = fields.map((field) => {
    const path = `${name}.${field}`;
    assert(Object.hasOwn(row, field), `Missing field: ${path}`);
    return `${field} |-> ${atom(row[field]!, path, schema[field])}`;
  });
  return `[${pairs.join(", ")}]`;
};

// The type checker takes more than linear time over one long literal, so a
// named operator carries each page of at most 32 rows. An indexed lookup
// selects a page, then a row within that page. The semantic set is the union
// of one small set for each page.
const RECORD_PAGE_SIZE = 32;

const numberedDefinitions = (
  prefix: string,
  type: string,
  items: readonly string[],
  open = "",
  close = "",
) => {
  const names = items.map((_, index) => `${prefix}${index}`);
  const definitions = items.map(
    (item, i) => `\\* @type: ${type};\n${names[i]} == ${open}${item}${close}`,
  );
  return { definitions, names };
};

/** One field declaration supplies both the fact type and the checker type. */
export const tlaRecords = <const Schema extends TlaRecordSchema>(
  name: string,
  fieldsSpec: Schema,
  values: readonly TlaFact<Schema>[],
): Definition => {
  modelName(name);
  const schema = { ...fieldsSpec };
  const keys = fieldsOf(schema);
  const fields = keys.map((field) => `${field}: ${schema[field]}`).join(", ");
  const sorted = keys.toSorted((left, right) => left.localeCompare(right));
  const alias = `${name.charAt(0).toLowerCase()}${name.slice(1)}Fact`;
  const rendered = values.map((value, index) =>
    record(value, `${name}[${index}]`, schema, sorted),
  );
  const type = `$${alias}`;
  const rows = numberedDefinitions(`${name}Record`, type, unique(rendered));
  const groups = chunk(RECORD_PAGE_SIZE)(rows.names).map((page) =>
    page.join(", "),
  );
  const parts = numberedDefinitions(
    `${name}Part`,
    `Set(${type})`,
    groups,
    "{",
    "}",
  );
  const pages = numberedDefinitions(
    `${name}Page`,
    `Seq(${type})`,
    groups,
    "<<",
    ">>",
  );
  const whole = parts.names.length === 0 ? "{}" : parts.names.join(" \\cup ");
  return {
    provides: { name, schema },
    symbols: [
      type,
      ...rows.names,
      ...parts.names,
      name,
      ...pages.names,
      `${name}Pages`,
      `${name}Count`,
      `${name}Indices`,
      `${name}At`,
    ],
    text: [
      `\\* @typeAlias: ${alias} = { ${fields} };`,
      ...rows.definitions,
      ...parts.definitions,
      `\\* @type: Set(${type});\n${name} == ${whole}`,
      ...pages.definitions,
      `\\* @type: Seq(Seq(${type}));\n${name}Pages == <<${pages.names.join(", ")}>>`,
      `${name}Count == ${rows.names.length}`,
      `${name}Indices == 1..${rows.names.length}`,
      `\\* ${name}At requires index \\in ${name}Indices; no value is defined outside that domain.`,
      `\\* @type: (Int) => ${type};\n${name}At(index) == ${name}Pages[((index - 1) \\div ${RECORD_PAGE_SIZE}) + 1][((index - 1) % ${RECORD_PAGE_SIZE}) + 1]`,
    ].join("\n"),
  };
};

export const tlaModule = (
  name: string,
  definitions: readonly Definition[],
): string => emitModule(name, "ModelRules", definitions);
