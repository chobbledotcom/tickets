import { assert } from "@std/assert";
import { join } from "@std/path";
import { once, range } from "#fp";
import { firstDuplicateBy, ownValue, unfold } from "#scripts/fp.ts";
import { projectRoot } from "#scripts/project-root.ts";
import type { TlaRecord } from "#scripts/verify-models/compiler/data.ts";
import { itemAt, requireValue } from "#shared/required-value.ts";
import {
  actionNames,
  checkFields,
  checkState,
  isWord,
  literal,
  separated,
  stateFields,
  type Tokens,
  take,
  word,
  words,
} from "./reader-tokens.ts";
import {
  type DefinitionReader,
  definitions,
  members,
  pairedRecords,
  recordPages,
  records,
} from "./tla-data.ts";

/** Read the emitted subset as predicates on a pair of states. An assignment
 * compares a supplied candidate, rather than constructing the next state. */
type Context = Readonly<Record<string, unknown>>;
type Read = ((scope: Context) => unknown) & { writes?: number };

// Only a conjunction, an existential or a local binding can carry a write.
const relation = (evaluate: Read, writes: number): Read =>
  Object.assign(evaluate, { writes });
const writeCount = (read: Read) => read.writes ?? 0;

const expectType =
  <T>(test: (value: unknown) => value is T, type: string) =>
  (value: unknown) => {
    assert(test(value), `Expected ${type}.`);
    return value;
  };

const safeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);
const integer = expectType(safeInteger, "a safe integer");
const truth = expectType((v) => typeof v === "boolean", "a boolean");
const set = expectType<readonly unknown[]>(Array.isArray, "a set");
const scalar = expectType(
  (v) => typeof v === "string" || typeof v === "boolean" || safeInteger(v),
  "a scalar",
);

const divisor = (value: unknown) => {
  const n = integer(value);
  assert(n > 0, "Expected a positive divisor.");
  return n;
};

const equal = (a: unknown, b: unknown) => {
  assert(typeof a === typeof b, "Expected two scalars of the same type.");
  return scalar(a) === scalar(b);
};

const operators: Record<string, (a: unknown, b: unknown) => unknown> = {
  "-": (a, b) => integer(integer(a) - integer(b)),
  ":=": equal,
  "..": (a, b) => range(integer(a), integer(b) + 1),
  "\\div": (a, b) => Math.floor(integer(a) / divisor(b)),
  "\\in": (a, b) => {
    const value = scalar(a);
    return set(b).some((item) => equal(item, value));
  },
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
    const operator = ownValue(scope, name);
    assert(
      typeof operator === "function" && operator.length === args.length,
      name,
    );
    return operator(...args.map((arg) => arg(scope)));
  };
};

const quantified = (tokens: Tokens, op: string): Read => {
  const key = word(tokens);
  take(tokens, "\\in");
  const domain = read(tokens);
  take(tokens, ":");
  const body = read(tokens);
  return relation(
    (scope) => {
      const values = set(domain(scope));
      const test = (item: unknown) => truth(body({ ...scope, [key]: item }));
      return op === "\\A" ? values.every(test) : values.some(test);
    },
    op === "\\E" ? writeCount(body) : 0,
  );
};

const prefix: Record<string, (tokens: Tokens, op: string) => Read> = {
  "\\A": quantified,
  "\\E": quantified,
  "~": (tokens) => {
    const value = read(tokens);
    return (scope) => !truth(value(scope));
  },
  IF: (tokens) => {
    const condition = read(tokens);
    take(tokens, "THEN");
    const left = read(tokens);
    take(tokens, "ELSE");
    const right = read(tokens);
    return (scope) => (truth(condition(scope)) ? left(scope) : right(scope));
  },
};

const group = (tokens: Tokens): Read => {
  const first = take(tokens);
  const special = ownValue(prefix, first);
  if (special) {
    const clause = special(tokens, first);
    take(tokens, ")");
    return clause;
  }
  const left = read(tokens, first);
  const operator = take(tokens);
  if (operator === ")") return left;
  if (operator === "/\\" || operator === "\\/") {
    const terms = [left, ...separated(tokens, ")", operator, read)];
    const all = operator === "/\\";
    return relation(
      (scope) => {
        const test = (term: Read) => truth(term(scope));
        return all ? terms.every(test) : terms.some(test);
      },
      all ? terms.reduce((total, term) => total + writeCount(term), 0) : 0,
    );
  }
  const right = read(tokens);
  take(tokens, ")");
  if (operator === "=>")
    return (scope) => !truth(left(scope)) || truth(right(scope));
  const apply = requireValue(ownValue(operators, operator), operator);
  const evaluate: Read = (scope) => apply(left(scope), right(scope));
  return operator === ":=" ? relation(evaluate, 1) : evaluate;
};

const lookup = (tokens: Tokens): Read => {
  const local = word(tokens);
  take(tokens, "==");
  const source = take(tokens);
  assert(isWord(source.split(".")[0]), `Invalid identifier: ${source}`);
  const value = source.includes(".")
    ? read(tokens, source)
    : call(tokens, source);
  take(tokens, "IN");
  const body = read(tokens);
  return relation(
    (scope) => body({ ...scope, [local]: value(scope) }),
    writeCount(body),
  );
};

const setOf = (tokens: Tokens): Read => {
  const first = take(tokens);
  if (first === "}") return () => [];
  const item = read(tokens, first);
  const separator = take(tokens);
  if (separator === "}") return (scope) => [item(scope)];
  if (separator === ",") {
    const rest = separated(tokens, "}", ",", read);
    return (scope) => [item(scope), ...rest.map((part) => part(scope))];
  }
  assert(separator === ":");
  const result = word(tokens);
  take(tokens, "\\in");
  take(tokens, "{");
  const candidate = word(tokens);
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
  assert(
    name && (name.endsWith("'") || isWord(name)),
    `Invalid identifier: ${token}`,
  );
  return (scope) => {
    assert(Object.hasOwn(scope, name), token);
    const value = scope[name];
    if (!field) return value;
    assert(
      value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.hasOwn(value, field),
      `Expected a record with field ${field}.`,
    );
    return Reflect.get(value, field);
  };
}

const parse = (
  text: string,
  targets: readonly string[] = [],
  label = "predicate",
) => {
  const raw = words(text);
  // Check every reference before a guard can skip its evaluation.
  const parts = unfold(0, (i) => {
    const token = raw[i];
    if (token === undefined) return null;
    const next = raw[i + 1];
    assert(token !== "'", `Unexpected prime in ${label}.`);
    assert(token !== ".", "Expected one record field.");
    if (next === "'") {
      assert(
        isWord(token) && raw[i + 2] === ":=",
        `Invalid prime in ${label}: ${token}`,
      );
      return { next: i + 2, value: `${token}'` };
    }
    if (label === "InitialValues" && next !== ":=") {
      assert(!targets.includes(token), `InitialValues reads state: ${token}`);
    }
    if (next !== ".") return { next: i + 1, value: token };
    const field = raw[i + 2];
    assert(isWord(token) && isWord(field), "Expected one record field.");
    return { next: i + 3, value: `${token}.${field}` };
  });
  const writes = parts.filter((_, i) => parts[i + 1] === ":=");
  checkFields(targets, writes, label);
  const tokens = parts.values();
  const clause = read(tokens);
  assert(
    writeCount(clause) === writes.length,
    `Invalid assignment in ${label}.`,
  );
  assert(tokens.next().done, text);
  return clause;
};

const modelRules = once(() =>
  Deno.readTextFileSync(join(projectRoot, "verification", "ModelRules.tla")),
);

const verdict = (rules: string) => {
  const match = /^ChecksStillPass\((\w+), (\w+)\) ==\s*([\s\S]+?)^={4,}/m.exec(
    rules,
  );
  assert(match, "ChecksStillPass");
  const [, first, second, body] = match;
  assert(first && second && body);
  assert(
    isWord(first) && isWord(second) && first !== second,
    "Invalid ChecksStillPass parameters.",
  );
  const evaluate = parse(`(${body})`);
  return (a: unknown, b: unknown) =>
    truth(evaluate({ [first]: truth(a), [second]: truth(b) }));
};

const element = <T>(items: readonly T[], index: unknown): T =>
  itemAt(items, integer(index) - 1, `Invalid sequence index: ${index}`);

/** The set and the indexed sequence can disagree. Read each independently. */
const constantsOf = (data: string, definition: DefinitionReader) => {
  const sets = data.matchAll(/^\\\* @type: Set\(Str\);\n(\w+) == /gm);
  const lookups = Array.from(data.matchAll(/^(\w+)At\(([^)\n]*)\) == (.*)$/gm));
  const duplicate = firstDuplicateBy((match: RegExpExecArray) => match[1])(
    lookups,
  );
  assert(duplicate === undefined, `Duplicate lookup: ${duplicate}At`);
  const constants = lookups.flatMap(([, name, argument, body]) => {
    assert(name && argument && body);
    const selection = /^(\w+)Pages\[(.+)\]\[(.+)\]$/.exec(body);
    assert(selection, `Invalid lookup: ${name}At`);
    const [, source, page, offset] = selection;
    assert(source && page && offset);
    assert(
      isWord(name) && isWord(argument) && isWord(source),
      `Invalid identifier in ${name}At.`,
    );
    const pages = recordPages(definition, source);
    const pageNumber = parse(`(${page})`);
    const rowNumber = parse(`(${offset})`);
    const at = (index: number) => {
      const scope = { [argument]: index };
      return element(element(pages, pageNumber(scope)), rowNumber(scope));
    };
    const count = `${name}Count`;
    const indices = `${name}Indices`;
    return [
      [name, records(definition, name)],
      [count, parse(definition(count))({})],
      [indices, parse(`(${definition(indices)})`)({})],
      [`${name}At`, at],
    ];
  });
  const names = Array.from(sets, ([, name]) => {
    assert(name && isWord(name), `Invalid identifier: ${name}`);
    return [name, members(definition, name)];
  });
  const pairs = Array.from(
    data.matchAll(
      /^\\\* @type: Set\(\{ actual: .+\n(\w+) == (?:\{\}|\w+Part0.*)$/gm,
    ),
    ([, name]) => [name!, pairedRecords(definition, name!)],
  );
  return Object.fromEntries([...names, ...constants, ...pairs]);
};

export const predicate = (data: string, rules = modelRules()) => {
  const definition = definitions(data);
  const fields = stateFields(data, definition("State"));
  const targets = fields.map((name) => `${name}'`);
  const actions = actionNames(definition("Advance")).map(
    (name) => [name, parse(definition(name), targets, name)] as const,
  );
  const clauses = new Map(actions);
  const advance = (scope: Context) =>
    actions.some(([, action]) => truth(action(scope)));
  const constants = {
    ...constantsOf(data, definition),
    ChecksStillPass: verdict(rules),
  };
  return (name: string) => {
    const start = name === "InitialValues";
    const step = !start && name !== "Allowed";
    const evaluate = !step
      ? parse(definition(name), start ? fields : [], name)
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
