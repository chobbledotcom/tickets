import { assert } from "@std/assert";
import * as v from "valibot";
import { firstDuplicateBy, unfold } from "#scripts/fp.ts";
import { tokenizeTla } from "#scripts/tla/lex.ts";
import type { TlaRecord } from "#scripts/verify-models/compiler/data.ts";
import { tlaScalar } from "#scripts/verify-models/scalars.ts";
import { parseJson } from "#shared/validation/parse.ts";

export type Tokens = ArrayIterator<string>;

export const words = (text: string) =>
  tokenizeTla(text).map(({ text }) => text);

export const take = (tokens: Tokens, expected?: string) => {
  const token = tokens.next().value;
  assert(
    token && (expected === undefined || token === expected),
    `Expected ${expected ?? "a token"}, got ${token ?? "end of input"}`,
  );
  return token;
};

const keywords = new Set(
  `ACTION ASSUME ASSUMPTION AXIOM BOOLEAN BY CASE CHOOSE CONSTANT CONSTANTS
   COROLLARY DEF DEFINE DOMAIN ELSE ENABLED EXCEPT EXTENDS FALSE HAVE HIDE IF
   IN INSTANCE LAMBDA LEMMA LET LOCAL MODULE NEW OBVIOUS OMITTED ONLY OTHER
   PICK PROOF PROPOSITION PROVE QED RECURSIVE STATE STRING SUBSET SUFFICES
   TAKE TEMPORAL THEN THEOREM TRUE UNCHANGED UNION USE VARIABLE VARIABLES
   WF_ SF_ WITH WITNESS`.split(/\s+/),
);

export const isWord = (name: string | undefined) =>
  name !== undefined && /^[A-Za-z]\w*$/.test(name) && !keywords.has(name);

export const word = (tokens: Tokens) => {
  const name = take(tokens);
  assert(isWord(name), `Invalid identifier: ${name}`);
  return name;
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

const integerText = v.pipe(
  v.string(),
  v.regex(/^-?(?:0|[1-9]\d*)$/, "Expected an integer."),
  v.transform(Number),
  v.safeInteger("Expected a safe integer."),
);

export const literal = (
  tokens: Tokens,
  first = take(tokens),
): TlaRecord[string] => {
  if (first === "TRUE" || first === "FALSE") return first === "TRUE";
  if (first.startsWith('"')) return parseJson(tlaScalar, first);
  const text = first === "-" ? `-${take(tokens)}` : first;
  const value = v.parse(integerText, text);
  return value === 0 ? 0 : value;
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
  const fields = separated(words(declarations).values(), undefined, ",", word);
  assert(new Set(fields).size === fields.length, "Duplicate VARIABLES");
  const tokens = words(state).values();
  take(tokens, "<<");
  checkFields(fields, separated(tokens, ">>", ",", word), "State");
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
      assert(isWord(name), `Invalid action: ${name}`);
      return [name];
    }).flat();
  const actions = choices();
  const duplicate = firstDuplicateBy((name: string) => name)(actions);
  assert(duplicate === undefined, `Duplicate action in Advance: ${duplicate}`);
  return actions;
};
