import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { tlaModule, tlaRecords } from "#scripts/verify-models/data.ts";
import {
  add,
  and,
  choose,
  eq,
  every,
  facts,
  gt,
  implies,
  inSet,
  lte,
  machine,
  not,
  or,
  select,
  some,
  stillPass,
  values,
} from "#scripts/verify-models/symbolic.ts";
import { records } from "#test-utils/tla-data.ts";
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
  const read = predicate(data, { Changes: records(data, "Changes") });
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
  const read = predicate(generated(bad), { Changes: bad });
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
  expect(() => example.start({ count } as typeof example.state)).toThrow(
    "initial",
  );
  const start = example.start({ count: 1, key: "x", ok: true });
  const event = example.step(true, {});
  const compile = (actions: Record<string, typeof event>) =>
    example.rules({ actions, safety: ok, start });
  expect(() => compile({})).toThrow("actions");
  expect(() => compile({ count: event })).toThrow("Conflicting");
});
