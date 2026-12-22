import { join } from "node:path";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  conformanceChecks,
  prepareConformance,
  replaceOnce,
} from "#scripts/verify-models/conformance.ts";
import { withTempDir } from "#test-utils/files.ts";
import { predicate } from "./symbolic-reader.ts";

it("refuses a stale fault or an ambiguous mutation", () => {
  for (const text of ["no anchor", "x x"])
    expect(() => replaceOnce(text, "x", "y")).toThrow(/exactly once/);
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
    expect(new Set(samples.map(({ data }) => data)).size).toBe(15);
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
