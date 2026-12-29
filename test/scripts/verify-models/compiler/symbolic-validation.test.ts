import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { lazyRef } from "#fp";
import {
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/compiler/data.ts";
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
  not,
  or,
  select,
  some,
  stillPass,
  values,
} from "#scripts/verify-models/compiler/symbolic.ts";
import {
  changes,
  complete,
  count,
  countsForKey,
  domains,
  example,
  initial,
  key,
  keys,
  ok,
  rules,
  schema,
} from "#test/scripts/verify-models/support/symbolic-fixture.ts";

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
  const event = example.unchanged(ok);
  const compile = (actions: Record<string, typeof event>) =>
    example.rules({ actions, safety: complete, start });
  expect(() => compile({})).toThrow("actions");
  expect(() => compile({ count: event })).toThrow("Conflicting");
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

it("checks each domain before it reads its dependencies", () => {
  for (const invalid of [null, undefined, {}, count]) {
    // @ts-expect-error Only a symbolic domain can supply the count.
    expect(() => example.domains({ ...domains, count: invalid })).toThrow(
      "Expected a symbolic domain.",
    );
  }
});

it("refuses a single flag in place of a bounded state space", () => {
  expect(() => rules(ok)).toThrow(/Missing domain: .*count.*key.*ok/);
});

it("refuses reserved words, bound names and conflicting sources", () => {
  for (const word of [
    "IF",
    "LET",
    "DEFS",
    "WF_flag",
    "SF_step",
    "TRUE",
    "ChecksStillPass",
    "Cardinality",
  ]) {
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
      actions: { Keep: other.unchanged(other.state.ok) },
      safety: complete,
      start: example.start(initial),
    }),
  ).toThrow("machine");
});

it("reports foreign fields before missing or circular bounds", () => {
  const other = machine({ count: "Int", total: "Int" });
  for (const [field, foreign] of Object.entries(other.state)) {
    const message = `Unknown state field: ${field}`;
    expect(() => rules(eq(foreign, 0))).toThrow(message);
    for (const domain of [values(foreign), values(count, foreign)]) {
      expect(() => example.domains({ ...domains, count: domain })).toThrow(
        message,
      );
      expect(() => rules(inSet(count, domain))).toThrow(message);
    }
  }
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
  for (const domain of [values(count, 2), countsForKey]) {
    const start = choose(keys, (k) =>
      choose(domain, (n) => example.start({ count: n, key: k, ok: true })),
    );
    expect(() => rules(complete, start)).toThrow("initial");
  }
});

it("rejects accidental JavaScript conditions, but accepts scalar updates", () => {
  const accidental = false as boolean & Condition;
  expect(() => example.unchanged(accidental)).toThrow("condition");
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
      return choose(values(k, ok), () => example.unchanged(ok));
    }),
  ).toThrow("one type");
  // @ts-expect-error A choice cannot change its type with the condition.
  expect(() => select(ok, key, count)).toThrow("one type");
});

it("rejects invalid conditions, operands and updates before emission", () => {
  for (const invalid of [null, {}, count, example.start(initial)]) {
    // @ts-expect-error Only a boolean expression can guard a step.
    expect(() => example.unchanged(invalid)).toThrow("condition");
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
    eq<number>(0, count),
  ]) {
    expect(() =>
      rules(and(inSet(key, keys), inSet(ok, values(true, false)), missing)),
    ).toThrow("count");
  }
  expect(() =>
    rules(and(eq(key, "x"), eq(ok, gt(count, 0)), eq(count, select(ok, 1, 0)))),
  ).toThrow("domain");
});

it("refuses a dependency cycle even when it can bind another field first", () => {
  expect(() =>
    example.domains({
      count: values(select(ok, 1, 0)),
      key: keys,
      ok: values(gt(count, 0)),
    }),
  ).toThrow("Missing domain: count, ok");
});

it("does not revisit manual bounds after their inputs become available", () => {
  expect(() =>
    rules(and(inSet(count, countsForKey), and(inSet(key, keys), eq(ok, true)))),
  ).toThrow("Missing domain: count");
  expect(() =>
    rules(
      matches(example.state, { count: select(ok, 1, 0), key: "x", ok: true }),
    ),
  ).toThrow("Missing domain: count");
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
