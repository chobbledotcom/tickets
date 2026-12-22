import { join } from "node:path";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  conformanceChecks,
  prepareConformance,
  replaceOnce,
} from "#scripts/verify-models/conformance.ts";
import { examples } from "#scripts/verify-models/conformance-cases.ts";
import { withTempDir } from "#test-utils/files.ts";
import { predicate } from "./symbolic-reader.ts";

it("refuses a stale fault or an ambiguous mutation", () => {
  for (const text of ["no anchor", "x x"])
    expect(() => replaceOnce(text, "x", "y")).toThrow(/exactly once/);
});

it("rejects a missing start or an equality in place of a state assignment", () => {
  const [finite] = examples;
  const data = finite.data();
  const read = (text: string) => finite.entry(finite.name, text);
  expect(() => read(data.replace("InitialValues", "Other"))).toThrow(
    /Missing conformance definition/,
  );
  for (const target of ["x", "x'"]) {
    expect(() => read(data.replace(`${target} :=`, `${target} =`))).toThrow(
      /Expected an assignment to x/,
    );
  }
});

it("preserves identifier and assignment text inside a quoted value", () => {
  const words = examples[2];
  const read = predicate(words.data());
  const state = { x: `State := x' "ready"`, y: false, z: 1 };
  expect(read("Ready")(state, state)).toBe(true);
  expect(read("Follow")(state, { ...state, y: true })).toBe(true);
  expect(read("Match")(state, state)).toBe(true);
  expect(read("AnyEmpty")(state, state)).toBe(false);
  expect(read("AllEmpty")(state, state)).toBe(true);
  expect(read("ChooseEmpty")(state, state)).toBe(false);
  expect(read("NoMatch")(state, state)).toBe(false);
  const idle = { ...state, x: "idle", z: -1 };
  expect(read("Dispatch")(idle, { ...idle, x: state.x })).toBe(true);
  expect(read("Dispatch")(idle, { ...idle, z: 0 })).toBe(false);
});

it("detects a missing choice without granting a change to a preserved field", () =>
  withTempDir(async (root) => {
    await prepareConformance(root);
    const checks = conformanceChecks(root);
    const samples = await Promise.all(
      checks.map(async (check) => ({
        check,
        data: await Deno.readTextFile(
          join(check.directory, `${check.module}Data.tla`),
        ),
      })),
    );
    const inputs = samples.filter(
      ({ check }) => check.kind === "control" || check.phase === "initial",
    );
    expect(new Set(inputs.map(({ data }) => data)).size).toBe(inputs.length);
    const example = (name: string) => {
      const sample = samples.find(
        ({ check }) =>
          check.module === "SymbolicSample" &&
          (check.kind === "control" ? check.name === name : name === "clean"),
      );
      if (!sample) throw new Error(`Missing example: ${name}`);
      return predicate(sample.data);
    };
    const read = example("clean");
    const state = { x: true, y: true, z: 0 };
    const pick = read("Pick");
    expect([-1, 0, 1].filter((z) => pick(state, { ...state, z }))).toEqual([
      -1, 1,
    ]);
    expect(pick(state, { ...state, x: false, z: 1 })).toBe(false);
    expect(read("Nested")(state, state)).toBe(true);
    const wrong = { ...state, z: 1 };
    const outside = { ...wrong, x: true, y: false, z: 2 };
    expect(read("Increment")(wrong, outside)).toBe(false);
    expect(
      example("a step outside the domain")("Increment")(wrong, outside),
    ).toBe(true);
    expect(read("Nested")(wrong, wrong)).toBe(false);
    const one = { ...state, y: false };
    const next = { ...one, z: 1 };
    expect(pick(one, next)).toBe(false);
    expect(
      example("disjunction instead of conjunction")("Pick")(one, next),
    ).toBe(true);
    expect(example("a captured inner variable")("Nested")(state, state)).toBe(
      false,
    );
  }));
