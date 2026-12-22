import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { lazyRef } from "#fp";
import { tlaModule, tlaRecords, tlaSet } from "#scripts/verify-models/data.ts";
import {
  add,
  and,
  booleans,
  type Condition,
  choose,
  eq,
  every,
  facts,
  gt,
  implies,
  inSet,
  lte,
  machine,
  matches,
  matchingValues,
  names,
  neq,
  not,
  or,
  select,
  some,
  stillPass,
  values,
} from "#scripts/verify-models/symbolic.ts";
import { predicate } from "./symbolic-reader.ts";

const schema = { delta: "Int", key: "Str", position: "Int" } as const;
const rows = [
  { delta: 1, key: "x", position: 1 },
  { delta: 2, key: "x", position: 2 },
  { delta: 0, key: "y", position: 3 },
];
const example = machine({ count: "Int", key: "Str", ok: "Bool" });
const { count, key, ok } = example.state;
const changes = facts("Changes", schema);
const keys = values("x", "y");

const generated = (observations: typeof rows) => {
  const coverage = every(keys, (k) => some(changes, (r) => eq(r.key, k)));
  const addChange = changes.indexed((r, index) =>
    example.step(eq(key, r.key), {
      count: add(count, r.delta),
      ok: stillPass(ok, eq(index, r.position)),
    }),
  );
  return tlaModule("Example", [
    tlaRecords("Changes", schema, observations),
    ...example.rules({
      actions: {
        Add: addChange,
        Reset: example.step(or(gt(count, 0), not(ok)), {
          count: 0,
          key: select(ok, "x", "y"),
        }),
      },
      safety: and(
        ok,
        inSet(ok, values(true, false)),
        inSet(count, values(0, 1, 2, 3, 4)),
        inSet(key, keys),
        lte(count, 2),
        implies(eq(key, "y"), not(gt(count, 0))),
      ),
      start: choose(keys, (k) =>
        example.start({ count: 0, key: k, ok: coverage }),
      ),
    }),
  ]);
};

const states = ["x", "y", "z"].flatMap((key) =>
  [0, 1, 2, 3, 4].flatMap((count) =>
    [true, false].map((ok) => ({ count, key, ok })),
  ),
);

const expectedTargets = (before: (typeof states)[number]) => {
  const { count, key, ok } = before;
  const increments = key === "x" ? [1, 2] : key === "y" ? [0] : [];
  const expected = increments.map((n) => ({ ...before, count: count + n }));
  const reset = { count: 0, key: ok ? "x" : "y", ok };
  const targets = count > 0 || !ok ? [...expected, reset] : expected;
  return states.filter((candidate) =>
    targets.some(
      (next) =>
        next.key === candidate.key &&
        next.count === candidate.count &&
        next.ok === candidate.ok,
    ),
  );
};
it("matches independent starts, verdicts and every successor, including unsafe results", () => {
  const data = generated(rows);
  const read = predicate(data);
  const initial = read("InitialValues");
  const safe = read("Allowed");
  const advance = read("Advance");
  expect(states.filter((s) => initial(s))).toEqual([
    { count: 0, key: "x", ok: true },
    { count: 0, key: "y", ok: true },
  ]);
  for (const before of states) {
    const { count, key, ok } = before;
    expect(safe(before)).toBe(
      ok && (key === "x" ? count <= 2 : key === "y" && count === 0),
    );
    if (count > 2) continue;
    const successors = states.filter((after) => advance(before, after));
    expect(successors).toEqual(expectedTargets(before));
  }
});

it("exposes a missing input and a misindexed observation instead of disabling the step", () => {
  const bad = [{ delta: 1, key: "x", position: 2 }];
  const read = predicate(generated(bad));
  const first = { count: 0, key: "x", ok: true };
  expect(read("InitialValues")(first)).toBe(false);
  expect(read("InitialValues")({ ...first, ok: false })).toBe(true);
  const next = { ...first, count: 1, ok: false };
  expect(read("Advance")(first, next)).toBe(true);
  expect(read("Allowed")(next)).toBe(false);
});

it("rejects invalid names, lost state fields and empty choice domains", () => {
  expect(() => facts("Injected == TRUE", schema)).toThrow("identifier");
  expect(() => machine({ bound0: "Bool" })).toThrow("identifier");
  expect(() => values(...([] as string[]))).toThrow("empty");
  expect(() =>
    example.start({ ...example.state, typo: 1 } as typeof example.state),
  ).toThrow("typo");
  // @ts-expect-error A start must supply every field.
  expect(() => example.start({ count: 0 })).toThrow(
    "Missing initial value: key",
  );
  const start = example.start({ count: 1, key: "x", ok: true });
  const event = example.step(ok, {});
  const compile = (actions: Record<string, typeof event>) =>
    example.rules({ actions, safety: complete, start });
  expect(() => compile({})).toThrow("actions");
  expect(() => compile({ count: event })).toThrow("Conflicting");
});

const initial = { count: 0, key: "x", ok: false };
const domains = { count: values(0, 1), key: keys, ok: booleans };
const complete = example.domains(domains);
const rules = (
  safety: Condition,
  start = example.start(initial),
  when: Condition = ok,
) =>
  example.rules({ actions: { Keep: example.step(when, {}) }, safety, start });

it("keeps the validated start and writes when the caller reuses the input", () => {
  const seed = { ...initial };
  const write = { count: 1 };
  const start = example.start(seed);
  const step = example.step(eq(count, 0), write);
  Object.assign(seed, { count, ok: true });
  Object.assign(write, { count: 2, key: "y" });
  const read = predicate(
    tlaModule(
      "Snapshot",
      example.rules({ actions: { Update: step }, safety: complete, start }),
    ),
  );
  const starts = read("InitialValues");
  const advance = read("Advance");
  expect(states.filter((s) => starts(s))).toEqual([initial]);
  expect(states.filter((s) => advance(initial, s))).toEqual([
    { ...initial, count: 1 },
  ]);
});

it("keeps each matching field as a bound and tests every expected value", () => {
  const safety = and(
    matches(example.state, { count: 1, key: "x" }),
    matches(example.state, { ok: neq(count, 0) }),
  );
  const safe = predicate(tlaModule("Match", rules(safety)))("Allowed");
  expect(states.filter((s) => safe(s))).toEqual([
    { count: 1, key: "x", ok: true },
  ]);
  const flag = machine({ ok: "Bool" });
  const block = flag.rules({
    actions: { Keep: flag.step(flag.state.ok, {}) },
    safety: flag.domains({ ok: booleans }),
    start: flag.start({ ok: false }),
  });
  expect(predicate(tlaModule("Flag", block))("Allowed")({ ok: false })).toBe(
    true,
  );
});

it("requires known match fields and one compatible domain per field", () => {
  expect(() => matches(example.state, {})).toThrow("empty");
  // @ts-expect-error No such column.
  expect(() => matches(example.state, { typo: 0 })).toThrow("typo");
  // @ts-expect-error A count cannot equal a string.
  expect(() => matches(example.state, { count: key })).toThrow("one type");
  // @ts-expect-error The count and key need bounds too.
  expect(() => example.domains({ ok: booleans })).toThrow("count");
  // @ts-expect-error The count needs an integer domain.
  expect(() => example.domains({ ...domains, count: keys })).toThrow("type");
  // @ts-expect-error No such field.
  expect(() => example.domains({ ...domains, typo: keys })).toThrow("typo");
});

it("binds the key before the counts that it selects, even in reverse schema order", () => {
  const safety = example.domains({
    count: matchingValues(
      changes,
      (row) => eq(row.key, key),
      (row) => row.delta,
    ),
    key: keys,
    ok: booleans,
  });
  const data = tlaModule("Dependent", [
    tlaRecords("Changes", schema, rows),
    ...rules(safety),
  ]);
  expect(data).toMatch(/^Allowed == .*key \\in .*count \\in /m);
  const allowed = predicate(data)("Allowed");
  expect(allowed({ ...initial, key: "x" })).toBe(false);
  expect(allowed({ ...initial, key: "y" })).toBe(true);
});

it("refuses a single flag in place of a bounded state space", () => {
  expect(() => rules(ok)).toThrow(/Missing domain: .*count.*key.*ok/);
});

it("refuses reserved words, bound names and conflicting sources", () => {
  for (const word of ["IF", "LET", "TRUE", "ChecksStillPass", "Cardinality"]) {
    expect(() => machine({ [word]: "Str" })).toThrow(word);
  }
  expect(() => machine({})).toThrow("empty");
  expect(() => facts("State", schema)).toThrow("State");
  expect(() => facts("Rows", { ELSE: "Int" })).toThrow("ELSE");
  expect(() => names("bound2")).toThrow("bound2");
  expect(() => rules(and(complete, inSet(key, names("Keep"))))).toThrow("Keep");
  expect(() =>
    rules(complete, undefined, eq(facts("count", schema).count, 1)),
  ).toThrow("count");
  const missing = rules(
    complete,
    undefined,
    some(changes, (r) => eq(r.key, key)),
  );
  expect(() => tlaModule("Example", missing)).toThrow("Changes");
  expect(() =>
    tlaModule("Example", [
      tlaRecords("Changes", { key: "Str" }, []),
      ...missing,
    ]),
  ).toThrow("Changes");
  expect(() =>
    tlaModule("Example", [tlaSet("Changes", ["x"]), ...missing]),
  ).toThrow("Changes");
});

it("rejects reads from another machine even when the column names match", () => {
  const other = machine({ ok: "Bool" });
  expect(() => rules(complete, undefined, other.state.ok)).toThrow("ok");
  expect(() => rules(complete, other.start({ ok: false }))).toThrow("machine");
  expect(() =>
    example.rules({
      actions: { Keep: other.step(other.state.ok, {}) },
      safety: complete,
      start: example.start(initial),
    }),
  ).toThrow("machine");
});

it("refuses current state in a start, even through nested choices and filters", () => {
  expect(() => example.start({ ...example.state, count: 0 })).toThrow(
    "initial",
  );
  expect(() => example.start({ ...initial, count: add(1, count) })).toThrow(
    "count",
  );
  expect(() =>
    example.start({ ...initial, ok: every(keys, (k) => eq(key, k)) }),
  ).toThrow("key");
  const filtered = matchingValues(
    changes,
    (r) => eq(r.key, key),
    (r) => r.delta,
  );
  for (const domain of [values(count, 2), filtered]) {
    const start = choose(keys, (k) =>
      choose(domain, (n) => example.start({ count: n, key: k, ok: true })),
    );
    expect(() => rules(complete, start)).toThrow("initial");
  }
});

it("rejects accidental JavaScript conditions, but accepts scalar updates", () => {
  const accidental = false as boolean & Condition;
  expect(() => example.step(accidental, {})).toThrow("condition");
  expect(() => rules(accidental)).toThrow("condition");
  expect(() => and(ok, accidental)).toThrow("condition");
  expect(() => some(keys, () => accidental)).toThrow("condition");
  expect(() => select(accidental, 1, 0)).toThrow("condition");
  expect(() => stillPass(ok, accidental)).toThrow("condition");
  expect(() =>
    example.step(ok, { ...initial, typo: 1 } as typeof initial),
  ).toThrow("typo");
  const missing: Record<string, undefined> = { key: undefined };
  expect(() => example.step(ok, missing)).toThrow("key");
});

it("requires one scalar type across literals, expressions and bound choices", () => {
  // @ts-expect-error A string and a number do not form one domain.
  expect(() => values("x", 1)).toThrow("one type");
  // @ts-expect-error A field and a computed choice must have the same type.
  expect(() => values(key, add(count, 1))).toThrow("one type");
  expect(() =>
    choose(keys, (k) => {
      // @ts-expect-error A bound string cannot share a domain with a flag.
      return choose(values(k, ok), () => example.step(ok, {}));
    }),
  ).toThrow("one type");
  // @ts-expect-error A choice cannot change its type with the condition.
  expect(() => select(ok, key, count)).toThrow("one type");
});

it("rejects invalid conditions, operands and updates before emission", () => {
  for (const invalid of [null, {}, count, example.start(initial)]) {
    // @ts-expect-error Only a boolean expression can guard a step.
    expect(() => example.step(invalid, {})).toThrow("condition");
    // @ts-expect-error The key needs text or a symbolic string.
    expect(() => example.step(ok, { key: invalid })).toThrow(/key|symbolic/);
  }
  // @ts-expect-error Implication is binary.
  expect(() => implies(ok, ok, ok)).toThrow("two conditions");
  for (const combine of [and, or]) {
    // @ts-expect-error A connective needs at least two operands.
    expect(() => combine(ok)).toThrow("two conditions");
  }
});

it("rejects invalid scalar operands and incompatible domains at construction", () => {
  for (const invalid of [null, {}, example.start(initial)]) {
    // @ts-expect-error A relation or a plain object is not a scalar.
    expect(() => eq(invalid, 1)).toThrow("symbolic scalar");
    // @ts-expect-error Membership needs a scalar.
    expect(() => inSet(invalid, keys)).toThrow("symbolic scalar");
  }
  // @ts-expect-error A string and an integer cannot be equal.
  expect(() => eq(key, count)).toThrow("one type");
  for (const op of [add, gt, lte]) {
    // @ts-expect-error Only integers support arithmetic and comparison.
    expect(() => op(key, 1)).toThrow("integer");
    // @ts-expect-error The right operand must also be an integer.
    expect(() => op(1, ok)).toThrow("integer");
  }
  for (const domain of [keys, names("Keys")]) {
    expect(() => inSet<number | string>(count, domain)).toThrow("type");
  }
  // @ts-expect-error A field has a scalar type but is not a set.
  expect(() => inSet(count, count)).toThrow("domain");
  // @ts-expect-error The quantifier needs a domain.
  expect(() => some(null, () => ok)).toThrow("domain");
  expect(() => gt(count, 1.5)).toThrow("safe integer");
  // @ts-expect-error Select requires both branches.
  expect(() => select(ok, 1)).toThrow("two choices");
  // @ts-expect-error Select has no third branch.
  expect(() => select(ok, 1, 2, 3)).toThrow("two choices");
});

it("refuses predicates and non-relations in action callbacks", () => {
  for (const invalid of [null, {}, ok]) {
    // @ts-expect-error A choice must return a relation.
    expect(() => choose(keys, () => invalid)).toThrow("relation");
    // @ts-expect-error An indexed choice must return a step.
    expect(() => changes.indexed(() => invalid)).toThrow("relation");
  }
  // @ts-expect-error A start is not a step.
  expect(() => changes.indexed(() => example.start(initial))).toThrow("step");
});

it("requires an unconditional finite constraint for each state field", () => {
  const bound = inSet(count, values(0, 1));
  for (const missing of [
    lte(count, 2),
    inSet(add(count, 0), values(0)),
    or(ok, bound),
    not(bound),
    implies(ok, bound),
    some(keys, () => bound),
    inSet(count, values(count)),
    eq(count, add(count, 1)),
  ]) {
    expect(() =>
      rules(and(inSet(key, keys), inSet(ok, values(true, false)), missing)),
    ).toThrow("count");
  }
  expect(() =>
    rules(and(eq(key, "x"), eq(ok, gt(count, 0)), eq(count, select(ok, 1, 0)))),
  ).toThrow("domain");
});

it("keeps only matching values through nested filters and a named domain", () => {
  const matching = matchingValues(
    changes,
    (r) => eq(r.key, key),
    (r) => r.delta,
  );
  const projected = matchingValues(
    matching,
    (n) => lte(n, 1),
    (n) => add(n, 1),
  );
  const data = tlaModule("Example", [
    tlaSet("Keys", ["x", "y"]),
    tlaRecords("Changes", schema, [
      ...rows,
      { delta: 0, key: "z", position: 4 },
    ]),
    ...rules(
      and(inSet(count, projected), inSet(key, names("Keys")), eq(ok, true)),
    ),
  ]);
  const allowed = predicate(data)("Allowed");
  expect(states.filter((s) => allowed(s))).toEqual([
    { count: 2, key: "x", ok: true },
    { count: 1, key: "y", ok: true },
  ]);
});

it("does not treat a quantified flag as a constraint on the flag itself", () => {
  expect(() =>
    rules(
      and(
        eq(count, 0),
        eq(key, "x"),
        eq(
          some(keys, () => ok),
          true,
        ),
      ),
    ),
  ).toThrow("ok");
});

it("refuses to reuse a bound variable outside the choice that supplies it", () => {
  const [captured, save] = lazyRef(() => ok);
  const capture = some(keys, (k) => {
    const match = eq(key, k);
    save(match);
    return match;
  });
  expect(() => rules(complete, undefined, and(capture, captured()))).toThrow(
    "scope",
  );
});

it("keeps the filter variable out of the projection of a matching set", () => {
  const [escaped, save] = lazyRef(() => key);
  const filtered = matchingValues(
    changes,
    (row) => {
      save(row.key);
      return eq(row.delta, 1);
    },
    () => escaped(),
  );
  expect(() => rules(complete, undefined, inSet(key, filtered))).toThrow(
    "escaped its scope",
  );
});

it("accepts equivalent table schemas in a different field order", () => {
  const reversed = Object.fromEntries(Object.entries(schema).toReversed());
  expect(Object.keys(reversed)).not.toEqual(Object.keys(schema));
  const data = tlaModule("Example", [
    tlaRecords("Changes", reversed, rows),
    ...rules(complete, undefined, eq(changes.count, 3)),
  ]);
  expect(predicate(data)("Advance")(initial, initial)).toBe(true);
});
