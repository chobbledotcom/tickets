import { assert } from "@std/assert";
import { atom, atomType, type TlaRecord } from "./data.ts";
import { assignments, emitModule, modelBlock, modelName } from "./emission.ts";

/** A guard reads only the named fields. The other fields can have any value. */
export type Move<State extends TlaRecord> = {
  readonly when: Partial<State>;
  readonly write: Partial<State>;
};

/** Each forbidden combination is a state that must never occur. */
export type FiniteMachine<State extends TlaRecord> = {
  readonly domains: { readonly [Key in keyof State]: readonly State[Key][] };
  readonly initial: State;
  readonly actions: Readonly<Record<string, readonly Move<State>[]>>;
  readonly forbidden: readonly Partial<State>[];
};

type Domains = FiniteMachine<TlaRecord>["domains"];

const declaration = ([field, values]: [string, Domains[string]]) => {
  modelName(field);
  assert(values.length > 0, `Empty domain for ${field}`);
  const type = atomType(values[0]!, field);
  assert(
    values.every((value) => atomType(value, field) === type),
    `${field} needs one type`,
  );
  return [field, type] as const;
};

const fieldValue = (
  domains: Domains,
  field: string,
  value: TlaRecord[string],
) => {
  assert(
    Object.hasOwn(domains, field) && domains[field]!.includes(value),
    `Out of domain: ${field}`,
  );
  return atom(value, field);
};

const and = (terms: readonly string[]) => terms.join(" /\\ ");

const guard = (domains: Domains, row: Partial<TlaRecord>) => {
  const terms = Object.entries(row).map(
    ([key, value]) => `${key} = ${fieldValue(domains, key, value!)}`,
  );
  assert(terms.length > 0, "Refuse an empty guard.");
  return and(terms);
};

/** Compile local updates, not a graph of reachable states. Apalache must
 * compose the updates and test preservation from any safe state. */
export const finiteData = (
  name: string,
  machine: FiniteMachine<TlaRecord>,
): string => {
  const { domains, initial, actions, forbidden } = machine;
  const schema = Object.fromEntries(Object.entries(domains).map(declaration));
  const fields = Object.keys(schema);
  assert(fields.length > 0, "Refuse an empty state.");
  const bounds = fields.map((field) => {
    const values = domains[field]!.map((value) => atom(value, field));
    return `${field} \\in {${values.join(", ")}}`;
  });
  const assign = (row: Partial<TlaRecord>, next: boolean) =>
    assignments(
      fields,
      row,
      next,
    )((key) => fieldValue(domains, key, row[key]!), false);
  const start = assign(initial, false);
  assert(forbidden.length > 0, "No forbidden state.");
  const laws = forbidden.map((row) => `~(${guard(domains, row)})`);
  const choice = ({ when, write }: Move<TlaRecord>) =>
    `  \\/ (${and([guard(domains, when), assign(write, true)])})`;
  const events = Object.entries(actions).map(([event, moves]) => {
    assert(moves.length > 0, `No choices for ${event}`);
    return [event, moves.map(choice).join("\n")] as const;
  });
  return emitModule(`${modelName(name)}Data`, "Apalache, Integers", [
    modelBlock(schema, events, start, and(laws), [], and(bounds)),
  ]);
};
