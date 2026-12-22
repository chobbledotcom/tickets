import { assert } from "@std/assert";
import { chunk, unique } from "#fp";
import {
  type Definition,
  emitModule,
  fieldsOf,
  modelName,
} from "./emission.ts";

type TlaAtom = string | boolean | number;

export type TlaRecord = Readonly<Record<string, TlaAtom>>;
export type TlaRecordSchema = Readonly<Record<string, "Str" | "Bool" | "Int">>;
type FieldValues = { Bool: boolean; Int: number; Str: string };
export type TlaFact<Schema extends TlaRecordSchema> = {
  readonly [Field in keyof Schema]: FieldValues[Schema[Field]];
};

export type ModelDataSource = () => Promise<string>;

/** Concatenate each named fact list across groups into one record of lists. */
export const concatFactTables = <
  Tables extends Readonly<Record<string, readonly unknown[]>>,
>(
  keys: readonly (keyof Tables)[],
  groups: readonly Tables[],
): Tables =>
  Object.fromEntries<readonly unknown[]>(
    keys.map((key) => [key, groups.flatMap((group) => group[key])]),
  ) as Tables;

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
    corrupt: (fact: Fact) => Fact,
  ]
): readonly Fact[] => {
  const index = victimIndex(facts, isVictim, missingMessage);
  return facts.with(index, corrupt(facts[index]!));
};

export const removeOneFact = <Fact>(...victim: Victim<Fact>): readonly Fact[] =>
  victim[0].toSpliced(victimIndex(...victim), 1);

export const atomType = (value: TlaAtom) => {
  if (typeof value === "boolean") return "Bool";
  if (typeof value === "number") return "Int";
  assert(typeof value === "string", "Expected a TLA scalar.");
  return "Str";
};

export const atom = (value: TlaAtom, field: string): string => {
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`The TLA integer at ${field} is not a safe integer.`);
    }
    return String(value);
  }
  // JSON can also emit backspace and Unicode escapes. TLA does not read them.
  assert(
    typeof value === "string" && !/(?![\t\n\f\r])[\p{Cc}\p{Cs}]/u.test(value),
    `Invalid TLA string at ${field}.`,
  );
  return JSON.stringify(value);
};

export const tlaSet = (
  name: string,
  values: readonly string[],
): Definition => ({
  provides: { name: modelName(name) },
  symbols: [name],
  text: `${name} == {${values.map((value) => atom(value, "set member")).join(", ")}}`,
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
    const value = row[field]!;
    assert(atomType(value) === schema[field], `Wrong type at ${path}`);
    return `${field} |-> ${atom(value, path)}`;
  });
  return `[${pairs.join(", ")}]`;
};

// The type checker takes more than linear time over one long literal, so a
// named operator carries each page of at most 32 rows. An indexed lookup
// selects a page, then a row within that page. The semantic set is the union
// of one small set for each page.
const RECORD_PAGE_SIZE = 32;

/** Names one operator for each page of values. `wrap` writes a page as a set
 *  or as a sequence of the given type. */
const pageOperators = (
  name: string,
  type: string,
  values: readonly string[],
  wrap: (members: string) => string,
): { definitions: string[]; names: string[] } => {
  const pages = chunk(RECORD_PAGE_SIZE)([...values]);
  const names = pages.map((_, index) => `${name}${index}`);
  return {
    definitions: pages.map(
      (page, index) =>
        `\\* @type: ${type};\n${names[index]} == ${wrap(page.join(", "))}`,
    ),
    names,
  };
};

type ListDefinitions = (
  name: string,
  type: string,
  values: readonly string[],
) => { definitions: string[]; names: string[] };

const indexedDefinitions: ListDefinitions = (name, type, values) => {
  const pages = pageOperators(
    `${name}Page`,
    `Seq(${type})`,
    values,
    (members) => `<<${members}>>`,
  );
  return {
    definitions: [
      ...pages.definitions,
      `\\* @type: Seq(Seq(${type}));\n${name}Pages == <<${pages.names.join(", ")}>>`,
      `${name}Count == ${values.length}`,
      `${name}Indices == 1..${values.length}`,
      `\\* ${name}At requires index \\in ${name}Indices; no value is defined outside that domain.`,
      `\\* @type: (Int) => ${type};\n${name}At(index) == ${name}Pages[((index - 1) \\div ${RECORD_PAGE_SIZE}) + 1][((index - 1) % ${RECORD_PAGE_SIZE}) + 1]`,
    ],
    names: [
      ...pages.names,
      `${name}Pages`,
      `${name}Count`,
      `${name}Indices`,
      `${name}At`,
    ],
  };
};

/** One small set for each page of rows, and the set of all rows as their
 *  union. A table with no row is the empty set. */
const pagedSet: ListDefinitions = (name, type, values) => {
  const parts = pageOperators(
    `${name}Part`,
    `Set(${type})`,
    values,
    (members) => `{${members}}`,
  );
  const whole = parts.names.length === 0 ? "{}" : parts.names.join(" \\cup ");
  return {
    definitions: [
      ...parts.definitions,
      `\\* @type: Set(${type});\n${name} == ${whole}`,
    ],
    names: [...parts.names, name],
  };
};

/** The type alias and one named definition for each record row. */
const namedRecordDefinitions = (
  name: string,
  alias: string,
  fields: string,
  rows: readonly string[],
): { definitions: string[]; names: string[] } => {
  const names = rows.map((_, index) => `${name}Record${index}`);
  return {
    definitions: [
      `\\* @typeAlias: ${alias} = { ${fields} };`,
      ...rows.map(
        (row, index) => `\\* @type: $${alias};\n${names[index]} == ${row}`,
      ),
    ],
    names,
  };
};

/** One field declaration supplies both the fact type and the checker type. */
export const tlaRecords = <const Schema extends TlaRecordSchema>(
  name: string,
  schema: Schema,
  values: readonly TlaFact<Schema>[],
): Definition => {
  modelName(name);
  const keys = fieldsOf(schema);
  const fields = keys.map((field) => `${field}: ${schema[field]}`).join(", ");
  const sorted = keys.toSorted((left, right) => left.localeCompare(right));
  const alias = `${name.charAt(0).toLowerCase()}${name.slice(1)}Fact`;
  const rendered = values.map((value, index) =>
    record(value, `${name}[${index}]`, schema, sorted),
  );
  const named = namedRecordDefinitions(name, alias, fields, unique(rendered));
  const parts = pagedSet(name, `$${alias}`, named.names);
  const index = indexedDefinitions(name, `$${alias}`, named.names);
  return {
    provides: { name, schema },
    symbols: [`$${alias}`, ...named.names, ...parts.names, ...index.names],
    text: [
      ...named.definitions,
      ...parts.definitions,
      ...index.definitions,
    ].join("\n"),
  };
};

export const tlaModule = (
  name: string,
  definitions: readonly Definition[],
): string => emitModule(name, "ModelRules", definitions);
