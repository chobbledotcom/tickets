import {
  booleans,
  type Condition,
  eq,
  facts,
  machine,
  matchingValues,
  values,
} from "#scripts/verify-models/compiler/symbolic.ts";

export const schema = { delta: "Int", key: "Str", position: "Int" } as const;
export const example = machine({ count: "Int", key: "Str", ok: "Bool" });
export const { count, key, ok } = example.state;
export const changes = facts("Changes", schema);
export const countsForKey = matchingValues(
  changes,
  (row) => eq(row.key, key),
  (row) => row.delta,
);
export const keys = values("x", "y");
export const initial = { count: 0, key: "x", ok: false };
export const domains = { count: values(0, 1), key: keys, ok: booleans };
export const complete = example.domains(domains);
export const rules = (
  safety: Condition,
  start = example.start(initial),
  when: Condition = ok,
) =>
  example.rules({ actions: { Keep: example.unchanged(when) }, safety, start });
