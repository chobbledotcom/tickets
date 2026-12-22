import { expect } from "@std/expect";
import { once } from "#fp";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import type { CheckPhase, ModelControl } from "#scripts/verify-models/spec.ts";
import { requireValue } from "#shared/required-value.ts";
import { expectSingle } from "#test-utils/assertions.ts";
import { members, recordPages, records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";
import { type FiniteView, readFinite } from "./successors.ts";

type FactChange =
  | { readonly append: TlaRecord }
  | {
      readonly match: (row: TlaRecord) => boolean;
      readonly patch: TlaRecord | null;
    };

const changedRows = (rows: readonly TlaRecord[], change: FactChange) => {
  if ("append" in change) {
    expect(rows).not.toContainEqual(change.append);
    return [...rows, change.append];
  }
  const victim = expectSingle(rows.filter(change.match));
  if (change.patch === null) return rows.filter((row) => row !== victim);
  const replacement = { ...victim, ...change.patch };
  expect(replacement).not.toEqual(victim);
  return rows.map((row) => (row === victim ? replacement : row));
};

/** Compare both views of every table, not just the row that exposes the fault. */
export const factControls = (
  module: string,
  tables: readonly string[],
  domains: readonly string[],
) => {
  const model = registeredModel(module);
  const baseline = once(async () => {
    const data = await model.data();
    return {
      domains: domains.map((key) => ({ key, values: members(data, key) })),
      tables: tables.map((key) => ({ key, rows: records(data, key) })),
    };
  });
  return async (
    name: string,
    table: string,
    change: FactChange,
    phase: CheckPhase = "step",
  ) => {
    const control = requireValue(
      model.controls.find((entry) => entry.name === name),
      `No control for ${name}.`,
    );
    expect(control.phase).toBe(phase);
    const clean = await baseline();
    const data = await control.data();
    expect(tables).toContain(table);
    for (const { key, values } of clean.domains) {
      expect(members(data, key)).toEqual(values);
    }
    for (const { key, rows } of clean.tables) {
      const expected = key === table ? changedRows(rows, change) : rows;
      expect(records(data, key)).toEqual(expected);
      expect(recordPages(data, key).flat()).toEqual(expected);
    }
  };
};

type Edge = readonly [before: TlaRecord, after: TlaRecord];

export const finiteHistory =
  ({ allowed, moves }: FiniteView) =>
  (action: string, [before, after]: Edge, [from, denied]: Edge) => {
    expect(allowed(before)).toBe(true);
    expect(allowed(after)).toBe(true);
    expect(moves(before, action)).toContainEqual(after);
    expect(allowed(from)).toBe(true);
    expect(moves(from)).not.toContainEqual(denied);
  };

/** Generate every input from independent domains, even those that safety
 * rules out. A control must change only the named worker decision. */
export const finiteControls = (
  model: FiniteView,
  domains: Record<string, readonly TlaRecord[string][]>,
  actions: readonly string[],
) => {
  const entries = Object.entries(domains);
  const bounds = new Map(
    entries.map(([key, values]) => [key, new Set(values)]),
  );
  expect(model.domains).toEqual(bounds);
  expect(model.actions).toEqual(actions);
  const states = entries.reduce<TlaRecord[]>(
    (rows, [key, values]) =>
      rows.flatMap((row) => values.map((value) => ({ ...row, [key]: value }))),
    [{}],
  );
  return async (
    control: ModelControl,
    fault: string,
    change: (before: TlaRecord, after: TlaRecord) => TlaRecord,
  ) => {
    expect(control.phase).toBe("step");
    expect(actions).toContain(fault);
    const broken = readFinite(await control.data());
    expect(broken.initial).toEqual(model.initial);
    expect(broken.domains).toEqual(bounds);
    expect(broken.actions).toEqual(actions);
    for (const before of states) {
      expect(broken.allowed(before)).toBe(model.allowed(before));
      const expected = actions.flatMap((action) => {
        const clean = model.moves(before, action);
        const rows =
          action === fault
            ? clean.map((after) => change(before, after))
            : clean;
        expect(broken.moves(before, action)).toEqual(rows);
        return rows;
      });
      expect(broken.moves(before)).toEqual(expected);
    }
    return broken.moves;
  };
};
