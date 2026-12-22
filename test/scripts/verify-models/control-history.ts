import { expect } from "@std/expect";
import { once } from "#fp";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import type { CheckPhase, ModelControl } from "#scripts/verify-models/spec.ts";
import { requireValue } from "#shared/required-value.ts";
import { members, recordPages, records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";
import { allowed, initialState, readMoves } from "./successors.ts";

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
  const victims = rows.filter(change.match);
  expect(victims).toHaveLength(1);
  const [victim] = victims;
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

export const finiteHistory = (data: string) => {
  const moves = readMoves(data);
  return (action: string, [before, after]: Edge, [from, denied]: Edge) => {
    expect(allowed(data, before)).toBe(true);
    expect(allowed(data, after)).toBe(true);
    expect(moves(before, action)).toContainEqual(after);
    expect(moves(before)).toContainEqual(after);
    expect(allowed(data, from)).toBe(true);
    expect(moves(from, action)).not.toContainEqual(denied);
    expect(moves(from)).not.toContainEqual(denied);
  };
};

/** Each finite fault changes a worker decision, not the safety test or the
 * other actions. Compare every input, even one that safety rules out. */
export const finiteControl = async <State extends TlaRecord>(
  model: string,
  control: ModelControl,
  states: readonly State[],
  actions: readonly string[],
  fault: string,
  change: (before: State, after: TlaRecord) => TlaRecord,
) => {
  expect(control.phase).toBe("step");
  const broken = await control.data();
  const cleanMoves = readMoves(model);
  const brokenMoves = readMoves(broken);
  expect(initialState(broken)).toEqual(initialState(model));
  for (const before of states) {
    expect(allowed(broken, before)).toBe(allowed(model, before));
    const expected = actions.flatMap((action) => {
      const clean = cleanMoves(before, action);
      const rows =
        action === fault ? clean.map((after) => change(before, after)) : clean;
      expect(brokenMoves(before, action)).toEqual(rows);
      return rows;
    });
    expect(brokenMoves(before)).toEqual(expected);
  }
  return brokenMoves;
};
