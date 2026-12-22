import { assert } from "@std/assert";
import { firstDuplicateBy, unfold } from "#scripts/fp.ts";
import { tokenizeTla } from "#scripts/tla-cpd/lex.ts";
import type { TlaRecord } from "#scripts/verify-models/data.ts";

export type Tokens = ArrayIterator<string>;

export const words = (text: string) =>
  tokenizeTla(text).map(({ text }) => text);

export const take = (tokens: Tokens, expected?: string) => {
  const token = tokens.next().value;
  assert(
    token && (!expected || token === expected),
    `Expected ${expected}, got ${token}`,
  );
  return token;
};

/** Only a token outside a quoted literal can separate two items. */
export const separated = <T>(
  tokens: Tokens,
  end: string | undefined,
  separator: string,
  item: (tokens: Tokens) => T,
): T[] =>
  unfold<boolean, T>(false, (done) => {
    if (done) return null;
    const value = item(tokens);
    const next = tokens.next().value;
    assert(next === end || next === separator, `Unexpected token: ${next}`);
    return { next: next === end, value };
  });

export const literal = (
  tokens: Tokens,
  first = take(tokens),
): TlaRecord[string] => {
  if (first === "TRUE" || first === "FALSE") return first === "TRUE";
  if (first.startsWith('"')) return JSON.parse(first);
  const text = first === "-" ? `-${take(tokens)}` : first;
  assert(/^-?\d+$/.test(text), text);
  const value = Number(text);
  assert(Number.isSafeInteger(value), `Not a safe integer: ${text}`);
  return value;
};

/** A frame, tuple or bound must name every declared variable exactly once. */
export const checkFields = (
  fields: readonly string[],
  names: readonly string[],
  label: string,
) => {
  const unique = new Set(names);
  assert(
    names.length === fields.length &&
      unique.size === fields.length &&
      fields.every((name) => unique.has(name)),
    `Invalid fields in ${label}: ${names.join(", ")}`,
  );
};

export const stateFields = (data: string, state: string) => {
  const declarations = /^VARIABLES\n((?: {2}.*\n)+)/m.exec(data)?.[1];
  assert(declarations, "Missing VARIABLES");
  const fields = separated(words(declarations).values(), undefined, ",", take);
  assert(new Set(fields).size === fields.length, "Duplicate VARIABLES");
  const tokens = words(state).values();
  take(tokens, "<<");
  checkFields(fields, separated(tokens, ">>", ",", take), "State");
  assert(tokens.next().done, "Unexpected token after State");
  return fields;
};

export const checkState = (fields: readonly string[], state: TlaRecord) =>
  checkFields(fields, Object.keys(state), "state");

export const actionNames = (advance: string): string[] => {
  const tokens = words(advance).values();
  const choices = (end?: string): string[] =>
    separated(tokens, end, "\\/", (input): string[] => {
      const name = take(input);
      if (name === "(") return choices(")");
      assert(/^[A-Za-z]\w*$/.test(name), `Invalid action: ${name}`);
      return [name];
    }).flat();
  const actions = choices();
  const duplicate = firstDuplicateBy((name: string) => name)(actions);
  assert(duplicate === undefined, `Duplicate action in Advance: ${duplicate}`);
  return actions;
};
