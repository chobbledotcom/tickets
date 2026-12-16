import { associateWith } from "@std/collections/associate-with";
import { mapKeys } from "@std/collections/map-keys";
import { mapValues } from "@std/collections/map-values";
import type * as v from "valibot";
import { chunk, unique } from "#fp";

type TlaAtom = string | boolean | number;

export type TlaRecord = Readonly<Record<string, TlaAtom>>;
export type TlaCollection = "Set" | "Seq";
export type TlaRecordSchema = Readonly<Record<string, "Str" | "Bool" | "Int">>;
type FieldValues = { Bool: boolean; Int: number; Str: string };
export type TlaFact<Schema extends TlaRecordSchema> = {
  readonly [Field in keyof Schema]: FieldValues[Schema[Field]];
};

export const moveFields = {
  eventId: "Str",
  sourceState: "Str",
  targetState: "Str",
} as const;

export const attemptFields = {
  ...moveFields,
  accepted: "Bool",
  sampleTag: "Str",
} as const;

export type ModelDataSource = () => Promise<string>;

/** A record schema whose fields are all integers. */
export const integerFields = <const Names extends readonly string[]>(
  names: Names,
): Record<Names[number], "Int"> =>
  associateWith(names, () => "Int") as Record<Names[number], "Int">;

export type PrefixedFields<
  Prefix extends string,
  Fields extends Readonly<Record<string, unknown>>,
> = {
  readonly [Key in keyof Fields &
    string as `${Prefix}${Capitalize<Key>}`]: Fields[Key];
};

/** Prefix each key of `fields` with `prefix`, capitalizing the first letter. */
export const prefixFields = <
  Prefix extends string,
  const Fields extends Readonly<Record<string, unknown>>,
>(
  prefix: Prefix,
  fields: Fields,
): PrefixedFields<Prefix, Fields> =>
  mapKeys(
    fields,
    (key) => `${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}`,
  ) as PrefixedFields<Prefix, Fields>;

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

/** Expand state fields into paired `before*` and `after*` TLA schema fields. */
export const beforeAfterFields = <
  const State extends Readonly<Record<string, "Bool" | "Int" | "Str">>,
>(
  state: State,
) =>
  ({
    ...mapKeys(state, (key) => `before${key}`),
    ...mapKeys(state, (key) => `after${key}`),
  }) as {
    readonly [Key in keyof State & string as `before${Key}`]: State[Key];
  } & {
    readonly [Key in keyof State & string as `after${Key}`]: State[Key];
  };

/** A data source that builds one fixed data module. Every model generator
 *  uses it, so no generator re-declares the curried factory. */
export const modelDataFor =
  (moduleFor: () => string): ModelDataSource =>
  async () =>
    moduleFor();

/** A data source over rows with each one changed by `corrupt`. A negative
 *  control feeds it to the checker, and the checker must reject it. */
export const corruptedDataFor =
  <Row>(rows: readonly Row[], moduleFor: (rows: readonly Row[]) => string) =>
  (corrupt: (row: Row) => Row): ModelDataSource =>
    modelDataFor(() => moduleFor(rows.map(corrupt)));

/** Change the one fact the predicate names, or throw when no fact does. A
 *  negative control corrupts one fact of the clean proof data; a changed
 *  shape fails here instead of corrupting nothing. */
export const corruptOneFact = <Fact>(
  facts: readonly Fact[],
  isVictim: (fact: Fact) => boolean,
  missingMessage: string,
  corrupt: (fact: Fact) => Fact,
): readonly Fact[] => {
  if (!facts.some((fact) => isVictim(fact))) {
    throw new Error(missingMessage);
  }
  return facts.map((fact) => (isVictim(fact) ? corrupt(fact) : fact));
};

const atom = (value: TlaAtom, field: string): string => {
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`The TLA integer at ${field} is not a safe integer.`);
    }
    return String(value);
  }
  return JSON.stringify(value);
};

export const tlaSet = (values: readonly string[]): string =>
  `{${values.map((value) => atom(value, "set member")).join(", ")}}`;

const record = (value: TlaRecord, name: string): string =>
  `[${Object.entries(value)
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([field, value]) => `${field} |-> ${atom(value, `${name}.${field}`)}`)
    .join(", ")}]`;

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

/** The definitions that one named list of values of one type renders. */
type ListDefinitions = (
  name: string,
  type: string,
  values: readonly string[],
) => string[];

const indexedDefinitions: ListDefinitions = (name, type, values) => {
  const pages = pageOperators(
    `${name}Page`,
    `Seq(${type})`,
    values,
    (members) => `<<${members}>>`,
  );
  return [
    ...pages.definitions,
    `\\* @type: Seq(Seq(${type}));\n${name}Pages == <<${pages.names.join(", ")}>>`,
    `${name}Count == ${values.length}`,
    `${name}Indices == 1..${values.length}`,
    `\\* ${name}At requires index \\in ${name}Indices; no value is defined outside that domain.`,
    `\\* @type: (Int) => ${type};\n${name}At(index) == ${name}Pages[((index - 1) \\div ${RECORD_PAGE_SIZE}) + 1][((index - 1) % ${RECORD_PAGE_SIZE}) + 1]`,
  ];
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
  return [
    ...parts.definitions,
    `\\* @type: Set(${type});\n${name} == ${whole}`,
  ];
};

/** Preserve a semantic string set and index its distinct identities separately. */
export const tlaStringSet = (name: string, values: readonly string[]): string =>
  [
    `${name} == ${tlaSet(values)}`,
    ...indexedDefinitions(
      name,
      "Str",
      unique([...values]).map((value) => atom(value, "set member")),
    ),
  ].join("\n");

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
  collection: TlaCollection = "Set",
): string => {
  const fields = Object.entries(schema)
    .map(([field, type]) => `${field}: ${type}`)
    .join(", ");
  const alias = `${name.charAt(0).toLowerCase()}${name.slice(1)}Fact`;
  const rendered = values.map((value, index) =>
    record(value, `${name}[${index}]`),
  );
  const rows = collection === "Seq" ? rendered : unique(rendered);
  const named = namedRecordDefinitions(name, alias, fields, rows);
  return [
    ...named.definitions,
    collection === "Seq"
      ? `\\* @type: Seq($${alias});\n${name} == <<${named.names.join(", ")}>>`
      : [
          ...pagedSet(name, `$${alias}`, named.names),
          ...indexedDefinitions(name, `$${alias}`, named.names),
        ].join("\n"),
  ].join("\n");
};

export const tlaModule = (
  name: string,
  definitions: readonly string[],
): string =>
  `---- MODULE ${name} ----\nEXTENDS Integers\n${definitions.join("\n")}\n====\n`;

/** Binds one module's name and the name and field schema of every record
 *  table in it. Each call supplies the rows and returns the module text. */
export const tlaRecordModuleFor =
  <const Schemas extends readonly TlaRecordSchema[]>(
    name: string,
    ...tables: {
      readonly [Index in keyof Schemas]: readonly [
        name: string,
        schema: Schemas[Index],
      ];
    }
  ) =>
  (
    ...rows: {
      readonly [Index in keyof Schemas]: readonly TlaFact<Schemas[Index]>[];
    }
  ): string =>
    tlaModule(
      name,
      tables.map(([table, schema], index) =>
        tlaRecords(table, schema, rows[index]!),
      ),
    );

/** Build a single-table TLA+ data module with extra constant header lines. */
export const tlaFactModuleFor =
  <Schema extends TlaRecordSchema>(
    moduleName: string,
    factSet: string,
    schema: Schema,
    headerLines: (facts: readonly TlaFact<Schema>[]) => readonly string[],
  ) =>
  (facts: readonly TlaFact<Schema>[]): string =>
    tlaModule(moduleName, [
      ...headerLines(facts),
      tlaRecords(factSet, schema, facts),
    ]);

/** The checker type note for one valibot field type. A field type outside the
 *  table has no checker note, so the generator stops instead of writing a
 *  wrong note. */
const TLA_TYPE_OF: Record<string, "Int" | "Bool" | "Str"> = {
  boolean: "Bool",
  number: "Int",
  picklist: "Str",
  string: "Str",
};

/** The checker type note for one valibot object schema: each field becomes a
 *  TLA primitive type, so one declaration drives both the TS record and the
 *  checker set. */
export const tlaSchemaOf = <T extends v.ObjectEntries>(
  schema: v.ObjectSchema<T, undefined>,
): Record<string, "Int" | "Bool" | "Str"> =>
  mapValues(schema.entries, (field) => {
    const tlaType = TLA_TYPE_OF[field.type];
    if (tlaType === undefined) {
      throw new Error(`No checker type note for field type ${field.type}.`);
    }
    return tlaType;
  });
