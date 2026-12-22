import { assert } from "@std/assert";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import { definitions } from "#test-utils/tla-data.ts";
import {
  actionNames,
  checkFields,
  checkState,
  literal,
  separated,
  stateFields,
  type Tokens,
  take,
  words,
} from "./reader-tokens.ts";

const conjunction = <T>(text: string, item: (tokens: Tokens) => T) =>
  separated(words(text).values(), undefined, "/\\", item);

const guard = (tokens: Tokens, key = take(tokens), op = take(tokens)) => {
  assert(op === "=");
  const value = literal(tokens);
  return { key, test: (state: TlaRecord) => state[key] === value };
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

const move = (line: string, fields: string[], name: string) => {
  assert(line.startsWith("  \\/ ("), `Invalid choice in ${name}: ${line}`);
  const tokens = words(line).values();
  take(tokens, "\\/");
  take(tokens, "(");
  const terms = separated(tokens, ")", "/\\", clause);
  assert(tokens.next().done, line);
  const writes = terms.filter((term) => "write" in term);
  const guards = terms.filter((term) => "test" in term);
  checkFields(
    fields,
    writes.map(({ key }) => key),
    name,
  );
  assert(
    guards.every(({ key }) => fields.includes(key)),
    name,
  );
  return (before: TlaRecord): TlaRecord[] => {
    if (!guards.every(({ test }) => test(before))) return [];
    return [Object.fromEntries(writes.map(({ write }) => write(before)))];
  };
};

export type FiniteView = {
  actions: readonly string[];
  domains: ReadonlyMap<string, ReadonlySet<TlaRecord[string]>>;
  initial: TlaRecord;
  allowed: (state: TlaRecord) => boolean;
  moves: (state: TlaRecord, event?: string) => TlaRecord[];
};

/** Compile only actions that Advance enables. Omit the separate pause. */
export const readFinite = (data: string): FiniteView => {
  const read = definitions(data);
  const fields = stateFields(data, read("State"));
  const entries = <T>(name: string, value: (tokens: Tokens) => T) => {
    const pairs = conjunction(read(name), (tokens) => {
      const key = take(tokens);
      return [key, value(tokens)] as const;
    });
    checkFields(
      fields,
      pairs.map(([key]) => key),
      name,
    );
    return pairs;
  };
  const initial = entries("InitialValues", (tokens) => {
    take(tokens, ":=");
    return literal(tokens);
  });
  const bounds = entries("InDomain", (tokens) => {
    take(tokens, "\\in");
    take(tokens, "{");
    return new Set(separated(tokens, "}", ",", literal));
  });
  const bans = conjunction(read("Allowed"), (tokens) => {
    take(tokens, "~");
    take(tokens, "(");
    const tests = separated(tokens, ")", "/\\", guard);
    assert(
      tests.every(({ key }) => fields.includes(key)),
      "Unknown field in Allowed",
    );
    return (state: TlaRecord) => tests.every(({ test }) => test(state));
  });
  const actions = actionNames(read("Advance"));
  const choices = new Map(
    actions.map((name) => {
      const lines = read(name).split("\n");
      return [name, lines.map((line) => move(line, fields, name))] as const;
    }),
  );
  const all = Array.from(choices.values()).flat();
  return {
    actions,
    allowed(state) {
      checkState(fields, state);
      return (
        bounds.every(([key, values]) => values.has(state[key]!)) &&
        !bans.some((banned) => banned(state))
      );
    },
    domains: new Map(bounds),
    initial: Object.fromEntries(initial),
    moves(before, event) {
      checkState(fields, before);
      const selected = event === undefined ? all : choices.get(event);
      return selected ? selected.flatMap((apply) => apply(before)) : [];
    },
  };
};
