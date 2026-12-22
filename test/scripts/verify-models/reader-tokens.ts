import { assert } from "@std/assert";
import { unfold } from "#scripts/fp.ts";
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

export const definition = (data: string, name: string): string => {
  const match = data.match(new RegExp(`^${name} == (.+)$`, "m"));
  assert(match?.[1], name);
  return match[1];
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

export const stateFields = (data: string) => {
  const declarations = /^VARIABLES\n((?: {2}.*\n)+)/m.exec(data)?.[1];
  assert(declarations, "Missing VARIABLES");
  const fields = separated(words(declarations).values(), undefined, ",", take);
  assert(new Set(fields).size === fields.length, "Duplicate VARIABLES");
  const tokens = words(definition(data, "State")).values();
  take(tokens, "<<");
  checkFields(fields, separated(tokens, ">>", ",", take), "State");
  assert(tokens.next().done, "Unexpected token after State");
  return fields;
};

export const checkState = (fields: readonly string[], state: TlaRecord) => {
  assert(
    Object.keys(state).length === fields.length &&
      fields.every((field) => Object.hasOwn(state, field)),
    "The state does not match the declared variables.",
  );
};

export const actionNames = (data: string): string[] => {
  const text = definition(data, "Advance");
  const body = text.startsWith("(") ? text.slice(1, -1) : text;
  return separated(words(body).values(), undefined, "\\/", take);
};
