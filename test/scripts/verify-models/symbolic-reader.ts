import { assert } from "@std/assert";
import { once, range } from "#fp";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import { itemAt, requireValue } from "#shared/required-value.ts";
import { members, recordPages, records } from "#test-utils/tla-data.ts";
import {
  actionNames,
  definition,
  literal,
  separated,
  type Tokens,
  take,
  words,
} from "./reader-tokens.ts";

/** Read the emitted subset as predicates on a pair of states. An assignment
 * compares a supplied candidate, rather than constructing the next state. */
type Context = Readonly<Record<string, unknown>>;
type Read = (scope: Context) => unknown;

const operators: Record<string, (a: unknown, b: unknown) => unknown> = {
  "-": (a, b) => Number(a) - Number(b),
  ":=": (a, b) => a === b,
  "..": (a, b) => range(Number(a), Number(b) + 1),
  "/\\": (a, b) => a && b,
  "\\/": (a, b) => a || b,
  "\\div": (a, b) => Math.floor(Number(a) / Number(b)),
  "\\in": (a, b) => Array.isArray(b) && b.includes(a),
  "%": (a, b) => Number(a) % Number(b),
  "+": (a, b) => Number(a) + Number(b),
  "<=": (a, b) => Number(a) <= Number(b),
  "=": (a, b) => a === b,
  "=>": (a, b) => !a || b,
  ">": (a, b) => Number(a) > Number(b),
};

const call = (tokens: Tokens, name: string): Read => {
  take(tokens, "(");
  const args = separated(tokens, ")", ",", read);
  return (scope) => {
    const operator = scope[name];
    assert(
      typeof operator === "function" && operator.length === args.length,
      name,
    );
    return operator(...args.map((arg) => arg(scope)));
  };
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
  if (operator === ")") return left;
  const apply = operators[operator];
  assert(apply, operator);
  const rest = separated(tokens, ")", operator, read);
  return (scope) =>
    rest.reduce<unknown>(
      (value, next) => apply(value, next(scope)),
      left(scope),
    );
};

const lookup = (tokens: Tokens): Read => {
  const local = take(tokens);
  take(tokens, "==");
  const value = call(tokens, take(tokens));
  take(tokens, "IN");
  const body = read(tokens);
  return (scope) => body({ ...scope, [local]: value(scope) });
};

const setOf = (tokens: Tokens): Read => {
  const item = read(tokens);
  const separator = take(tokens);
  if (separator === "}") return (scope) => [item(scope)];
  if (separator === ",") {
    const rest = separated(tokens, "}", ",", read);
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
    case "ChecksStillPass":
      return call(tokens, token);
    case "LET":
      return lookup(tokens);
  }
  if (/^[-0-9"]/.test(token) || token === "TRUE" || token === "FALSE") {
    const value = literal(tokens, token);
    return () => value;
  }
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
  const raw = words(text);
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

const modelRules = once(() =>
  Deno.readTextFileSync(
    new URL("../../../verification/ModelRules.tla", import.meta.url),
  ),
);

const verdict = (rules: string) => {
  const match = /^ChecksStillPass\((\w+), (\w+)\) ==\s*([\s\S]+?)^={4,}/m.exec(
    rules,
  );
  assert(match, "ChecksStillPass");
  const [, first, second, body] = match;
  assert(first && second && body);
  const evaluate = parse(`(${body})`);
  return (a: unknown, b: unknown) => evaluate({ [first]: a, [second]: b });
};

const element = <T>(items: readonly T[], index: unknown): T => {
  assert(typeof index === "number");
  return itemAt(items, index - 1, `Invalid sequence index: ${index}`);
};

/** The set and the indexed sequence can disagree. Read each independently. */
const constantsOf = (data: string) => {
  const sets = data.matchAll(/^(\w+) == \{(?:".*")?\}$/gm);
  const lookups = data.matchAll(
    /^(\w+)At\((\w+)\) == (\w+)Pages\[(.+)\]\[(.+)\]$/gm,
  );
  const constants = Array.from(lookups).flatMap((match) => {
    const [, name, argument, source, page, offset] = match;
    assert(name && argument && source && page && offset);
    const pages = recordPages(data, source);
    const pageNumber = parse(`(${page})`);
    const rowNumber = parse(`(${offset})`);
    const at = (index: number) => {
      const scope = { [argument]: index };
      return element(element(pages, pageNumber(scope)), rowNumber(scope));
    };
    const count = `${name}Count`;
    const indices = `${name}Indices`;
    return [
      [name, records(data, name)],
      [count, parse(definition(data, count))({})],
      [indices, parse(`(${definition(data, indices)})`)({})],
      [`${name}At`, at],
    ];
  });
  const names = Array.from(sets, ([, name]) => {
    assert(name);
    return [name, members(data, name)];
  });
  return Object.fromEntries([...names, ...constants]);
};

export const predicate = (data: string, rules = modelRules()) => {
  const events = actionNames(data);
  const clauses = new Map(
    events.map((event) => [event, parse(definition(data, event))] as const),
  );
  const constants = { ...constantsOf(data), ChecksStillPass: verdict(rules) };
  return (name: string) => {
    const evaluate =
      name === "Advance" || name === "InitialValues" || name === "Allowed"
        ? parse(definition(data, name))
        : requireValue(clauses.get(name), `${name} is not in Advance.`);
    return (before: TlaRecord, after: TlaRecord = {}) => {
      const next = Object.entries(after).map(([field, value]) => [
        `${field}'`,
        value,
      ]);
      const scope = { ...constants, ...before, ...Object.fromEntries(next) };
      if (name !== "Advance") return evaluate(scope);
      const actions = Array.from(clauses, ([event, clause]) => [
        event,
        clause(scope),
      ]);
      return evaluate({ ...scope, ...Object.fromEntries(actions) });
    };
  };
};
