import { assert } from "@std/assert";
import { once, range } from "#fp";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import { itemAt, requireValue } from "#shared/required-value.ts";
import { members, recordPages, records } from "#test-utils/tla-data.ts";
import {
  actionNames,
  checkFields,
  checkState,
  definition,
  literal,
  separated,
  stateFields,
  type Tokens,
  take,
  words,
} from "./reader-tokens.ts";

/** Read the emitted subset as predicates on a pair of states. An assignment
 * compares a supplied candidate, rather than constructing the next state. */
type Context = Readonly<Record<string, unknown>>;
type Read = (scope: Context) => unknown;

const integer = (value: unknown) => {
  assert(
    typeof value === "number" && Number.isSafeInteger(value),
    "Expected a safe integer.",
  );
  return value;
};

const truth = (value: unknown) => {
  assert(typeof value === "boolean", "Expected a boolean.");
  return value;
};

const set = (value: unknown): readonly unknown[] => {
  assert(Array.isArray(value), "Expected a set.");
  return value;
};

const divisor = (value: unknown) => {
  const n = integer(value);
  assert(n > 0, "Expected a positive divisor.");
  return n;
};

const equal = (a: unknown, b: unknown) => {
  assert(
    typeof a === typeof b && ["boolean", "number", "string"].includes(typeof a),
    "Expected two scalars of the same type.",
  );
  return a === b;
};

const operators: Record<string, (a: unknown, b: unknown) => unknown> = {
  "-": (a, b) => integer(integer(a) - integer(b)),
  ":=": equal,
  "..": (a, b) => range(integer(a), integer(b) + 1),
  "\\div": (a, b) => Math.floor(integer(a) / divisor(b)),
  "\\in": (a, b) => set(b).some((item) => equal(item, a)),
  "%": (a, b) => {
    const modulus = divisor(b);
    const remainder = integer(a) % modulus;
    return remainder < 0 ? remainder + modulus : remainder;
  },
  "+": (a, b) => integer(integer(a) + integer(b)),
  "<=": (a, b) => integer(a) <= integer(b),
  "=": equal,
  ">": (a, b) => integer(a) > integer(b),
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
    const values = set(domain(scope));
    const test = (item: unknown) => truth(body({ ...scope, [key]: item }));
    return op === "\\A" ? values.every(test) : values.some(test);
  };
};

const special = (tokens: Tokens, first: string): Read => {
  if (first === "\\E" || first === "\\A") return quantified(tokens, first);
  if (first === "~") {
    const value = read(tokens);
    return (scope) => !truth(value(scope));
  }
  const condition = read(tokens);
  take(tokens, "THEN");
  const left = read(tokens);
  take(tokens, "ELSE");
  const right = read(tokens);
  return (scope) => (truth(condition(scope)) ? left(scope) : right(scope));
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
  if (operator === "/\\" || operator === "\\/") {
    const terms = [left, ...separated(tokens, ")", operator, read)];
    return (scope) => {
      const test = (term: Read) => truth(term(scope));
      return operator === "/\\" ? terms.every(test) : terms.some(test);
    };
  }
  const right = read(tokens);
  take(tokens, ")");
  if (operator === "=>")
    return (scope) => !truth(left(scope)) || truth(right(scope));
  const apply = operators[operator];
  assert(Object.hasOwn(operators, operator) && apply, operator);
  return (scope) => apply(left(scope), right(scope));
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
  return (scope) =>
    set(domain(scope))
      .filter((row) => truth(keep({ ...scope, [candidate]: row })))
      .map((row) => item({ ...scope, [result]: row }));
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

const parse = (
  text: string,
  targets: readonly string[] = [],
  label = "predicate",
) => {
  const raw = words(text);
  const parts = raw.flatMap((token, i) => {
    if (token === "'" || token === "." || raw[i - 1] === ".") return [];
    if (raw[i + 1] === "'") return [`${token}'`];
    if (raw[i + 1] === ".") return [`${token}.${raw[i + 2]}`];
    return [token];
  });
  const writes = parts.filter((_, i) => parts[i + 1] === ":=");
  checkFields(targets, writes, label);
  const tokens = parts.values();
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
  return (a: unknown, b: unknown) =>
    truth(evaluate({ [first]: truth(a), [second]: truth(b) }));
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
  const fields = stateFields(data);
  const targets = fields.map((name) => `${name}'`);
  const actions = actionNames(data).map(
    (name) => [name, parse(definition(data, name), targets, name)] as const,
  );
  const clauses = new Map(actions);
  const advance = (scope: Context) =>
    actions.some(([, action]) => truth(action(scope)));
  const constants = { ...constantsOf(data), ChecksStillPass: verdict(rules) };
  return (name: string) => {
    const start = name === "InitialValues";
    const step = !start && name !== "Allowed";
    const evaluate = !step
      ? parse(definition(data, name), start ? fields : [], name)
      : name === "Advance"
        ? advance
        : requireValue(clauses.get(name), `${name} is not in Advance.`);
    return (before: TlaRecord, after?: TlaRecord) => {
      checkState(fields, before);
      if (!step) return truth(evaluate({ ...constants, ...before }));
      assert(after, `Missing next state for ${name}`);
      checkState(fields, after);
      const next = fields.map((field, i) => [targets[i], after[field]]);
      return truth(
        evaluate({ ...constants, ...before, ...Object.fromEntries(next) }),
      );
    };
  };
};
