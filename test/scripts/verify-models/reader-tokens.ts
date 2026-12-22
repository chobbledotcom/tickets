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
  return Number(text);
};

export const definition = (data: string, name: string): string => {
  const match = data.match(new RegExp(`^${name} == (.+)$`, "m"));
  assert(match?.[1], name);
  return match[1];
};

export const actionNames = (data: string): string[] => {
  const text = definition(data, "Advance");
  const body = text.startsWith("(") ? text.slice(1, -1) : text;
  return separated(words(body).values(), undefined, "\\/", take);
};
