import { assert } from "@std/assert";
import { tokenizeTla } from "#scripts/tla-cpd/lex.ts";
import type { TlaRecord } from "#scripts/verify-models/data.ts";

/** Read the emitted subset as predicates on a pair of states. An assignment
 * compares a supplied candidate, rather than constructing the next state. */
type Context = Readonly<Record<string, unknown>>;
type Read = (scope: Context) => unknown;
type Tokens = ArrayIterator<string>;

const take = (tokens: Tokens, expected?: string) => {
  const token = tokens.next().value;
  assert(
    token && (!expected || token === expected),
    `Expected ${expected}, got ${token}`,
  );
  return token;
};

const operators: Record<string, (a: unknown, b: unknown) => unknown> = {
  ":=": (a, b) => a === b,
  "/\\": (a, b) => a && b,
  "\\/": (a, b) => a || b,
  "\\in": (a, b) => Array.isArray(b) && b.includes(a),
  "+": (a, b) => Number(a) + Number(b),
  "<=": (a, b) => Number(a) <= Number(b),
  "=": (a, b) => a === b,
  "=>": (a, b) => !a || b,
  ">": (a, b) => Number(a) > Number(b),
};

const separated = (tokens: Tokens, end: string, separator: string): Read[] => {
  const first = read(tokens);
  const next = take(tokens);
  if (next === end) return [first];
  assert(next === separator);
  return [first, ...separated(tokens, end, separator)];
};

const quantified = (tokens: Tokens, op: string): Read => {
  const key = take(tokens);
  take(tokens, "\\in");
  const domain = read(tokens);
  take(tokens, ":");
  const body = read(tokens);
  return (scope) => {
    const values = domain(scope);
    assert(Array.isArray(values));
    const test = (item: unknown) => body({ ...scope, [key]: item });
    return op === "\\A" ? values.every(test) : values.some(test);
  };
};

const special = (tokens: Tokens, first: string): Read => {
  if (first === "\\E" || first === "\\A") return quantified(tokens, first);
  if (first === "~") {
    const value = read(tokens);
    return (scope) => !value(scope);
  }
  const condition = read(tokens);
  take(tokens, "THEN");
  const left = read(tokens);
  take(tokens, "ELSE");
  const right = read(tokens);
  return (scope) => (condition(scope) ? left(scope) : right(scope));
};

const group = (tokens: Tokens): Read => {
  const first = take(tokens);
  if (["\\E", "\\A", "~", "IF"].includes(first)) {
    const clause = special(tokens, first);
    take(tokens, ")");
    return clause;
  }
  const left = read(tokens, first);
  const operator = take(tokens);
  const apply = operators[operator];
  assert(apply, operator);
  const rest = separated(tokens, ")", operator);
  return (scope) =>
    rest.reduce<unknown>(
      (value, next) => apply(value, next(scope)),
      left(scope),
    );
};

const lookup = (tokens: Tokens): Read => {
  const local = take(tokens);
  take(tokens, "==");
  const table = take(tokens).replace(/At$/, "");
  take(tokens, "(");
  const index = read(tokens);
  take(tokens, ")");
  take(tokens, "IN");
  const body = read(tokens);
  return (scope) => {
    const rows = scope[table];
    assert(Array.isArray(rows));
    return body({ ...scope, [local]: rows[Number(index(scope)) - 1] });
  };
};

const setOf = (tokens: Tokens): Read => {
  const item = read(tokens);
  const separator = take(tokens);
  if (separator === ",") {
    const rest = separated(tokens, "}", ",");
    return (scope) => [item(scope), ...rest.map((part) => part(scope))];
  }
  assert(separator === ":");
  const result = take(tokens);
  take(tokens, "\\in");
  take(tokens, "{");
  const candidate = take(tokens);
  take(tokens, "\\in");
  const domain = read(tokens);
  take(tokens, ":");
  const keep = read(tokens);
  take(tokens, "}");
  take(tokens, "}");
  return (scope) => {
    const rows = domain(scope);
    assert(Array.isArray(rows));
    return rows
      .filter((row) => keep({ ...scope, [candidate]: row }))
      .map((row) => item({ ...scope, [result]: row }));
  };
};

function read(tokens: Tokens, token = take(tokens)): Read {
  switch (token) {
    case "(":
      return group(tokens);
    case "{":
      return setOf(tokens);
    case "ChecksStillPass": {
      take(tokens, "(");
      const checks = separated(tokens, ")", ",");
      return (scope) => checks.every((check) => check(scope));
    }
    case "LET":
      return lookup(tokens);
    case "TRUE":
      return () => true;
    case "FALSE":
      return () => false;
  }
  if (/^[0-9"]/.test(token)) return () => JSON.parse(token);
  const [name, field] = token.split(".");
  return (scope) => {
    assert(name && Object.hasOwn(scope, name), token);
    const value = scope[name];
    if (!field) return value;
    assert(value && typeof value === "object" && Object.hasOwn(value, field));
    return Reflect.get(value, field);
  };
}

const parse = (text: string) => {
  const raw = tokenizeTla(text).map((token) => token.text);
  const tokens = raw
    .flatMap((token, i) => {
      if (token === "'" || token === "." || raw[i - 1] === ".") return [];
      if (raw[i + 1] === "'") return [`${token}'`];
      if (raw[i + 1] === ".") return [`${token}.${raw[i + 2]}`];
      return [token];
    })
    .values();
  const clause = read(tokens);
  assert(tokens.next().done, text);
  return clause;
};

export const predicate = (
  data: string,
  tables: Record<string, readonly TlaRecord[]>,
  sets: Record<string, readonly string[]> = {},
) => {
  const indices = Object.entries(tables).flatMap(([name, rows]) => [
    [`${name}Indices`, rows.map((_, i) => i + 1)],
    [`${name}Count`, rows.length],
  ]);
  const definitions = (name: string) => {
    const match = data.match(new RegExp(`^${name} == (.*)$`, "m"));
    assert(match?.[1], name);
    return match[1];
  };
  const events = definitions("Advance").slice(1, -1).split(" \\/ ");
  const clauses = events.map(
    (event) => [event, parse(definitions(event))] as const,
  );
  const constants = { ...tables, ...sets, ...Object.fromEntries(indices) };
  return (name: string) => {
    const evaluate = parse(definitions(name));
    return (before: TlaRecord, after: TlaRecord = {}) => {
      const next = Object.entries(after).map(([field, value]) => [
        `${field}'`,
        value,
      ]);
      const scope = { ...constants, ...before, ...Object.fromEntries(next) };
      if (name !== "Advance") return evaluate(scope);
      const actions = clauses.map(([event, clause]) => [event, clause(scope)]);
      return evaluate({ ...scope, ...Object.fromEntries(actions) });
    };
  };
};
