import * as v from "valibot";
import { requiredMapValue } from "#fp";
import { uniqueMapBy } from "#scripts/fp.ts";
import { tlaScalar } from "#scripts/verify-models/data.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseJson } from "#shared/validation/parse.ts";

export type DefinitionReader = (name: string, wrap?: RegExp) => string;

/** A finite action continues to the next definition or the module end. */
export const definitions = (data: string): DefinitionReader => {
  const matches = data.matchAll(
    /^(\w+) ==(?: (.+)|((?:\n(?!\w+ ==|={4,}$).*)*))$/gm,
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

const braces = /^\{(.*)\}$/;
const sequence = /^<<(.*)>>$/;
const strings = v.array(v.string());
const rows = v.array(v.record(v.string(), tlaScalar));

export const members = (data: string, name: string) =>
  parseJson(strings, `[${definitions(data)(name, braces)}]`);

const recordTokens: Record<string, string> = {
  "[": "{",
  "]": "}",
  FALSE: "false",
  TRUE: "true",
};

const jsonToken = (token: string) => {
  if (token.startsWith('"')) return token;
  if (token.endsWith("|->")) {
    return `${JSON.stringify(token.slice(0, -3).trim())}:`;
  }
  return requireValue(
    recordTokens[token],
    "The checker record token is unknown.",
  );
};

const references = (body: string) => (body === "" ? [] : body.split(/,\s*/));

/** Decode the set and the indexed pages from their own row references. */
const decodeGroups = (read: DefinitionReader, groups: string[], wrap: RegExp) =>
  groups.map((name) => {
    const bodies = references(read(name, wrap)).map((key) =>
      read(key, /^(\[.*\])$/),
    );
    const json = bodies
      .join(",")
      .replaceAll(
        /"(?:\\.|[^"\\])*"|[A-Za-z_]\w*\s*\|->|\[|\]|\bTRUE\b|\bFALSE\b/g,
        jsonToken,
      );
    return parseJson(rows, `[${json}]`);
  });

export const records = (data: string, name: string) => {
  const read = definitions(data);
  const whole = read(name);
  const parts = whole === "{}" ? [] : whole.split(" \\cup ");
  return decodeGroups(read, parts, braces).flat();
};

export const recordPages = (data: string, name: string) => {
  const read = definitions(data);
  const pages = references(read(`${name}Pages`, sequence));
  return decodeGroups(read, pages, sequence);
};
