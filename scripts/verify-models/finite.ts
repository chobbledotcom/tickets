import { assert } from "@std/assert";
import { atom, type TlaRecord } from "#scripts/verify-models/data.ts";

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

const identifier = (name: string): string => {
  assert(/^[A-Za-z][A-Za-z0-9_]*$/.test(name), `Invalid identifier: ${name}`);
  return name;
};

const declaration = (domains: Domains, field: string): string => {
  const values = domains[field]!;
  assert(values.length > 0, `Empty domain for ${field}`);
  const first = values[0];
  assert(
    values.every((value) => typeof value === typeof first),
    `${field} needs one type`,
  );
  const type =
    typeof first === "boolean"
      ? "Bool"
      : typeof first === "number"
        ? "Int"
        : "Str";
  return `  \\* @type: ${type};\n  ${identifier(field)}`;
};

const checkedFields = (domains: Domains, row: Partial<TlaRecord>): string[] => {
  const names = Object.keys(row);
  for (const field of names) {
    assert(
      Object.hasOwn(domains, field) && domains[field]!.includes(row[field]!),
      `Out of domain: ${field}`,
    );
  }
  return names;
};

const and = (terms: readonly string[]) => terms.join(" /\\ ");

const guard = (domains: Domains, row: Partial<TlaRecord>) => {
  const fields = checkedFields(domains, row);
  assert(fields.length > 0, "Refuse an empty guard.");
  return and(fields.map((key) => `${key} = ${atom(row[key]!, key)}`));
};

/** Assign every next value, including each field that the event preserves. */
const action = (domains: Domains, move: Move<TlaRecord>): string => {
  checkedFields(domains, move.write);
  const writes = Object.keys(domains).map((field) => {
    const next = Object.hasOwn(move.write, field)
      ? atom(move.write[field]!, field)
      : field;
    return `${field}' := ${next}`;
  });
  return `  \\/ (${and([guard(domains, move.when), ...writes])})`;
};

/** Compile local updates, not a graph of reachable states. Apalache must
 * compose the updates and test preservation from any safe state. */
export const finiteData = (
  name: string,
  machine: FiniteMachine<TlaRecord>,
): string => {
  const { domains, initial, actions, forbidden } = machine;
  const fields = Object.keys(domains);
  const events = Object.keys(actions);
  const names = [
    ...fields,
    ...events,
    "State",
    "InDomain",
    "InitialValues",
    "Allowed",
    "Advance",
    "Init",
    "Safety",
    "Next",
  ];
  assert(new Set(names).size === names.length, "Conflicting model names.");
  const declarations = fields.map((field) => declaration(domains, field));
  const bounds = fields.map((field) => {
    const values = domains[field]!.map((value) => atom(value, field));
    return `${field} \\in {${values.join(", ")}}`;
  });
  checkedFields(domains, initial);
  const start = fields.map((field) => {
    assert(Object.hasOwn(initial, field), `Missing initial value: ${field}`);
    return `${field} := ${atom(initial[field]!, field)}`;
  });
  assert(forbidden.length > 0, "No forbidden state.");
  const laws = forbidden.map((row) => `~(${guard(domains, row)})`);
  const choices = Object.entries(actions).map(([event, moves]) => {
    assert(moves.length > 0, `No choices for ${event}`);
    return `${identifier(event)} ==\n${moves.map((move) => action(domains, move)).join("\n")}`;
  });
  assert(choices.length > 0, "No actions.");
  return [
    `---- MODULE ${identifier(name)}Data ----`,
    "EXTENDS Apalache, Integers",
    "VARIABLES",
    declarations.join(",\n"),
    `InitialValues == ${and(start)}`,
    `State == <<${fields.join(", ")}>>`,
    `InDomain == ${and(bounds)}`,
    `Allowed == ${and(laws)}`,
    ...choices,
    `Advance == ${events.join(" \\/ ")}`,
    "====\n",
  ].join("\n");
};
