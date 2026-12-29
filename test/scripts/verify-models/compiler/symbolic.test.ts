import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/compiler/data.ts";
import {
  add,
  and,
  booleans,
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
  matchesInOrder,
  matchingValues,
  names,
  neq,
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
  example,
  initial,
  key,
  keys,
  ok,
  rules,
  schema,
} from "#test/scripts/verify-models/support/symbolic-fixture.ts";
import { predicate } from "#test/scripts/verify-models/support/symbolic-reader.ts";

const rows = [
  { delta: 1, key: "x", position: 1 },
  { delta: 2, key: "x", position: 2 },
  { delta: 0, key: "y", position: 3 },
];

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

it("compares every selected field at the same index and rejects either extra tail", () => {
  const inputs = { delta: "Int", key: "Str" } as const;
  const expected = rows.map(({ delta, key }) => ({ delta, key }));
  const actual = tlaRecords("Changes", schema, rows);
  const compare = (required: typeof expected) => {
    const table = tlaRecords("Inputs", inputs, required);
    const same = matchesInOrder(actual, table);
    const data = tlaModule("Ordered", [
      actual,
      table,
      ...rules(complete, example.start({ ...initial, ok: same })),
    ]);
    return predicate(data)("InitialValues")({ ...initial, ok: true });
  };
  expect(compare(expected)).toBe(true);
  expect(compare(expected.toReversed())).toBe(false);
  expect(compare(expected.with(1, { delta: 2, key: "y" }))).toBe(false);
  expect(compare(expected.with(1, { delta: 3, key: "x" }))).toBe(false);
  expect(compare(expected.slice(0, 2))).toBe(false);
  expect(compare([...expected, { delta: 3, key: "x" }])).toBe(false);
  expect(compare([])).toBe(false);
});

it("requires a nonempty projection with the same field types as the observations", () => {
  const actual = tlaRecords("Changes", schema, rows);
  expect(() =>
    matchesInOrder(actual, tlaRecords("Needed", { unknown: "Int" }, [])),
  ).toThrow("unknown");
  expect(() =>
    // @ts-expect-error The key is a string in the observed table.
    matchesInOrder(actual, tlaRecords("Needed", { key: "Int" }, [])),
  ).toThrow("key");
});

it("cannot drop a row between a comparison and the emitted evidence", () => {
  const actual = tlaRecords("Changes", schema, rows);
  const shortened = tlaRecords("Changes", schema, rows.slice(1));
  const required = tlaRecords("Inputs", schema, rows);
  const same = matchesInOrder(actual, required);
  expect(() =>
    tlaModule("Drift", [
      shortened,
      required,
      ...rules(complete, example.start({ ...initial, ok: same })),
    ]),
  ).toThrow("Different table for Changes");
});

it("keeps the state types for writes and declarations after the caller changes its schema", () => {
  const fields = { flag: "Bool" } as const;
  const model = machine(fields);
  Object.assign(fields, { extra: "Str", flag: "Int" });
  const blocks = model.rules({
    actions: { Clear: model.step(model.state.flag, { flag: false }) },
    safety: model.domains({ flag: booleans }),
    start: model.start({ flag: true }),
  });
  const data = tlaModule("Flags", blocks);
  expect(data).toMatch(/\\\* @type: Bool;\s+flag\s+State == <<flag>>/);
  const read = predicate(data);
  expect(read("Allowed")({ flag: false })).toBe(true);
  expect(read("Clear")({ flag: true }, { flag: false })).toBe(true);
});

it("keeps the field types that a fact lookup needs when the caller changes its schema", () => {
  const fields = { ...schema };
  const table = facts("Changes", fields);
  Object.assign(fields, { key: "Int" });
  const guard = some(table, (row) => eq(row.key, key));
  const data = tlaModule("Snapshot", [
    tlaRecords("Changes", schema, rows),
    ...rules(complete, undefined, guard),
  ]);
  expect(predicate(data)("Keep")(initial, initial)).toBe(true);
});

it("checks the emitted table type rather than the caller's later schema", () => {
  const fields = { ...schema };
  const table = tlaRecords("Changes", fields, rows);
  const changed = { ...schema, key: "Int" } as const;
  Object.assign(fields, changed);
  const incompatible = facts("Changes", changed);
  const guard = some(incompatible, (row) => eq(row.key, count));
  expect(() =>
    tlaModule("Snapshot", [table, ...rules(complete, undefined, guard)]),
  ).toThrow("Wrong schema for Changes");
});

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
});

it("accepts a later bound when an earlier equality needs an unbound field", () => {
  const safety = and(eq(ok, gt(count, 0)), complete);
  const allowed = predicate(tlaModule("Later", rules(safety)))("Allowed");
  expect(allowed(initial)).toBe(true);
  expect(allowed({ ...initial, count: 1 })).toBe(false);
});

it("binds the key before the counts that it selects, even in reverse schema order", () => {
  const safety = example.domains({
    count: countsForKey,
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

it("keeps only matching values through nested filters and a named domain", () => {
  const projected = matchingValues(
    countsForKey,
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
      and(inSet(key, names("Keys")), inSet(count, projected), eq(ok, true)),
    ),
  ]);
  const allowed = predicate(data)("Allowed");
  expect(states.filter((s) => allowed(s))).toEqual([
    { count: 2, key: "x", ok: true },
    { count: 1, key: "y", ok: true },
  ]);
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
