import { assert } from "@std/assert";
import * as v from "valibot";
import { requiredMapValue } from "#fp";
import { claimUnique, uniqueMapBy } from "#scripts/fp.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  isWord,
  literal,
  separated,
  take,
  word,
  words,
} from "#test/scripts/verify-models/reader-tokens.ts";

export type DefinitionReader = (name: string, wrap?: RegExp) => string;

/** A finite action continues to the next definition or the module end. */
export const definitions = (data: string): DefinitionReader => {
  const matches = data.matchAll(
    /^(\w+) ==(?: ([^\r\n]+)|((?:\n(?!\w+ ==|={4,}$)[^\r\n]*)*))$/gm,
  );
  const index = uniqueMapBy(
    Array.from(matches),
    (match) => match[1]!,
    (name) => {
      throw new Error(`Duplicate checker definition: ${name}`);
    },
  );
  return (name: string, wrap = /^([\s\S]+)$/) => {
    const match = requiredMapValue(index, name);
    const text = match[2] ?? match[3]!.slice(1);
    return requireValue(wrap.exec(text)?.[1], `Invalid definition: ${name}`);
  };
};

const reader = (data: string | DefinitionReader) =>
  typeof data === "string" ? definitions(data) : data;

const braces = /^\{(.*)\}$/s;
const sequence = /^<<(.*)>>$/;
const member = v.string();

export const members = (data: string | DefinitionReader, name: string) => {
  const body = reader(data)(name, braces);
  if (body === "") return [];
  return separated(words(body).values(), undefined, ",", (tokens) =>
    v.parse(member, literal(tokens)),
  );
};

const record = (text: string) => {
  const tokens = words(text).values();
  take(tokens, "[");
  const claim = claimUnique<string>();
  const fields = separated(tokens, "]", ",", (input) => {
    const name = take(input);
    assert(isWord(name), `Invalid checker field: ${name}`);
    assert(claim(name), `Duplicate checker field: ${name}`);
    take(input, "|->");
    return [name, literal(input)] as const;
  });
  assert(tokens.next().done, "Unexpected token after checker record.");
  return Object.fromEntries(fields);
};

const references = (body: string) => (body === "" ? [] : body.split(/,\s*/));

/** Decode the set and the indexed pages from their own row references. */
const decodeGroups = (read: DefinitionReader, groups: string[], wrap: RegExp) =>
  groups.map((name) =>
    references(read(name, wrap)).map((key) => record(read(key))),
  );

const partsOf = (read: DefinitionReader, name: string) => {
  const whole = read(name);
  return whole === "{}" ? [] : whole.split(" \\cup ");
};

export const records = (data: string | DefinitionReader, name: string) => {
  const read = reader(data);
  return decodeGroups(read, partsOf(read, name), braces).flat();
};

/** Resolve the two references in each pair from their own definitions. */
export const pairedRecords = (read: DefinitionReader, name: string) =>
  partsOf(read, name).flatMap((part) =>
    separated(words(read(part, braces)).values(), undefined, ",", (tokens) => {
      take(tokens, "[");
      const field = (key: string) => {
        take(tokens, key);
        take(tokens, "|->");
        return record(read(word(tokens)));
      };
      const actual = field("actual");
      take(tokens, ",");
      const expected = field("expected");
      take(tokens, "]");
      return { actual, expected };
    }),
  );

export const recordPages = (data: string | DefinitionReader, name: string) => {
  const read = reader(data);
  const pages = references(read(`${name}Pages`, sequence));
  return decodeGroups(read, pages, sequence);
};
