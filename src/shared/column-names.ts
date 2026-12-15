// effects: pure
/** A column name as the code names it: `min_visits` becomes `minVisits`. */
export type CamelWord<Name extends string> =
  Name extends `${infer Head}_${infer Tail}`
    ? `${Head}${Capitalize<CamelWord<Tail>>}`
    : Name;

/** A code name as the column names it: `minVisits` becomes `min_visits`. */
export type SnakeWord<Name extends string> =
  Name extends `${infer Head}${infer Tail}`
    ? `${Head extends Lowercase<Head> ? Head : `_${Lowercase<Head>}`}${SnakeWord<Tail>}`
    : Name;

/** A row with each key as the code names it. */
export type CamelCased<Row> = {
  [Key in keyof Row & string as CamelWord<Key>]: Row[Key];
};

/** A record with each key as the column names it. */
export type SnakeCased<Input> = {
  [Key in keyof Input & string as SnakeWord<Key>]: Input[Key];
};

/** The same values under keys that `rename` gives. */
const renamedKeys = (
  record: object,
  rename: (key: string) => string,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [rename(key), value]),
  );

/** A column name as the code names it. Each word after an underscore starts
 *  with a capital letter. */
export const fieldName = (column: string): string =>
  column.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** A code name as the column names it. Each capital letter becomes an
 *  underscore and the small letter. */
export const columnName = (field: string): string =>
  field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** A row with each key as the code names it. */
export const camelCaseKeys = <Row extends object>(row: Row): CamelCased<Row> =>
  renamedKeys(row, fieldName) as CamelCased<Row>;

/** A record with each key as the column names it. */
/* jscpd:ignore-start -- paired generic key-case conversion wrapper */
export const snakeCaseKeys = <Input extends object>(
  input: Input,
): SnakeCased<Input> => renamedKeys(input, columnName) as SnakeCased<Input>;
/* jscpd:ignore-end */

type CamelMapped<Obj> = {
  readonly [Key in keyof Obj as Key extends string
    ? CamelWord<Key>
    : never]: Obj[Key];
};

/** A wire value with each key, at every depth, as the code names it. */
export type CamelCasedDeep<Value> = Value extends readonly (infer Item)[]
  ? readonly CamelCasedDeep<Item>[]
  : Value extends object
    ? CamelMapped<{ readonly [Key in keyof Value]: CamelCasedDeep<Value[Key]> }>
    : Value;

type WireObject<Value> = {
  readonly [Key in keyof Value]: WireInput<Value[Key]>;
};

/** A value that a wire serializer takes. Each object, at every depth, names
 *  its keys the way the code does or the way the wire does. */
export type WireInput<Value> = Value extends readonly (infer Item)[]
  ? readonly WireInput<Item>[]
  : Value extends object
    ? WireObject<Value> | CamelMapped<WireObject<Value>>
    : Value;
