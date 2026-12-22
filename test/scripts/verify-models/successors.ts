import { assert } from "@std/assert";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import {
  actionNames,
  definition,
  literal,
  separated,
  type Tokens,
  take,
  words,
} from "./reader-tokens.ts";

const conjunction = <T>(text: string, item: (tokens: Tokens) => T) =>
  separated(words(text).values(), undefined, "/\\", item);

export const initialState = (data: string): TlaRecord => {
  const fields = conjunction(definition(data, "InitialValues"), (tokens) => {
    const key = take(tokens);
    take(tokens, ":=");
    return [key, literal(tokens)] as const;
  });
  return Object.fromEntries(fields);
};

const guard = (tokens: Tokens, key = take(tokens), op = take(tokens)) => {
  assert(op === "=");
  const value = literal(tokens);
  return { key, test: (state: TlaRecord) => state[key] === value };
};

export const allowed = (data: string, state: TlaRecord): boolean => {
  const bounds = conjunction(definition(data, "InDomain"), (tokens) => {
    const key = take(tokens);
    take(tokens, "\\in");
    take(tokens, "{");
    const domain = separated(tokens, "}", ",", literal);
    return domain.some((item) => item === state[key]);
  });
  const bans = conjunction(definition(data, "Allowed"), (tokens) => {
    take(tokens, "~");
    take(tokens, "(");
    const tests = separated(tokens, ")", "/\\", guard);
    return tests.every(({ test }) => test(state));
  });
  return bounds.every(Boolean) && !bans.some(Boolean);
};

const clause = (tokens: Tokens) => {
  const key = take(tokens);
  const operator = take(tokens);
  if (operator !== "'") return guard(tokens, key, operator);
  take(tokens, ":=");
  const text = take(tokens);
  const value = text === key ? null : literal(tokens, text);
  return {
    key,
    write: (state: TlaRecord) => {
      const previous = state[key];
      assert(previous !== undefined, key);
      return [key, value ?? previous] as const;
    },
  };
};

const move = (line: string) => {
  const tokens = words(line).values();
  take(tokens, "\\/");
  take(tokens, "(");
  const terms = separated(tokens, ")", "/\\", clause);
  assert(tokens.next().done, line);
  const writes = terms.filter((term) => "write" in term);
  const guards = terms.filter((term) => "test" in term);
  const keys = new Set(writes.map(({ key }) => key));
  assert(
    keys.size === writes.length && guards.every(({ key }) => keys.has(key)),
  );
  return (before: TlaRecord): TlaRecord[] => {
    assert(keys.size === Object.keys(before).length);
    if (!guards.every(({ test }) => test(before))) return [];
    return [Object.fromEntries(writes.map(({ write }) => write(before)))];
  };
};

/** Compile only actions that Advance enables. Omit the separate pause. */
export const readMoves = (data: string) => {
  const lines = data.split("\n");
  const actions = actionNames(data).map((name) => {
    const start = lines.indexOf(`${name} ==`);
    assert(start >= 0, name);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => !line.startsWith("  \\/ ("));
    assert(end > 0, name);
    return { moves: rest.slice(0, end).map(move), name };
  });
  return (before: TlaRecord, event?: string): TlaRecord[] =>
    actions.flatMap(({ name, moves }) =>
      event === undefined || event === name
        ? moves.flatMap((apply) => apply(before))
        : [],
    );
};

export const successors = (data: string, before: TlaRecord, event?: string) =>
  readMoves(data)(before, event);
