import { expect } from "@std/expect";
import { join } from "@std/path";
import { it } from "@std/testing/bdd";
import { examples } from "#scripts/verify-models/conformance/cases.ts";
import {
  conformanceChecks,
  prepareConformance,
  replaceOnce,
} from "#scripts/verify-models/conformance/suite.ts";
import { readFinite } from "#test/scripts/verify-models/support/successors.ts";
import { predicate } from "#test/scripts/verify-models/support/symbolic-reader.ts";
import { tempDir } from "#test-utils/files.ts";

it("refuses a stale, ambiguous or unchanged fault", () => {
  for (const text of ["no anchor", "x x"])
    expect(() => replaceOnce(text, "x", "y")).toThrow(/exactly once/);
  expect(() => replaceOnce("x", "x", "x")).toThrow(/exactly once/);
});

it("inserts dollar sequences in fault text literally", () => {
  expect(replaceOnce("left x right", "x", "$& $$ $` $'")).toBe(
    "left $& $$ $` $' right",
  );
});

const [finite] = examples;
const finiteEntry = (text: string) => finite.entry(finite.name, text);

it("rejects a repeated action even when it replaces a missing action", () => {
  const data = finite.data();
  expect(() => finiteEntry(data.replace("Refuse ==", "Flip =="))).toThrow(
    /Duplicate conformance definition: Flip/,
  );
  expect(() => finiteEntry(data.replace("Refuse ==", "Other =="))).toThrow(
    /Missing conformance definition/,
  );
});

it("rejects a missing start or an equality in place of a state assignment", () => {
  const data = finite.data();
  for (const other of ["Other", "InitialValues(n)"]) {
    expect(() => finiteEntry(data.replace("InitialValues", other))).toThrow(
      /Missing conformance definition/,
    );
  }
  for (const target of ["x", "x'"]) {
    expect(() =>
      finiteEntry(data.replace(`${target} :=`, `${target} =`)),
    ).toThrow(/Expected an assignment to x/);
  }
});

it("refuses a prime or assignment outside a state write", () => {
  const data = finite.data();
  for (const [from, to] of [
    ["x := FALSE", "other := FALSE"],
    ["x := FALSE", "x' := FALSE"],
    ["x' := TRUE", "other' := TRUE"],
    ["x' := TRUE", "row.x' := TRUE"],
    ["x' := TRUE", "x := TRUE"],
    ["x' := TRUE", "row.x := TRUE"],
    ["InDomain ==", "InDomain == x' := FALSE /\\ "],
    ["Advance ==", "Advance == x' := FALSE /\\ "],
  ] as const) {
    expect(() => finiteEntry(data.replace(from, to))).toThrow(
      /Invalid state write/,
    );
  }
});

it("ends an observed rule at a declaration, a function or the end of input", () => {
  const data = finite.data();
  const withoutEnd = data.slice(0, data.indexOf("===="));
  const expected = finiteEntry(data);
  expect(finiteEntry(withoutEnd)).toBe(expected);
  const extra = withoutEnd.replace("Advance ==", "Extra(n) == n\nAdvance ==");
  expect(finiteEntry(`${extra}VARIABLES\n  extra\n====\n`)).toBe(expected);
});

it("keeps x, y and z as record labels in the candidate law", () => {
  const sample = examples[1];
  const entry = sample.entry(sample.name, sample.data());
  for (const field of ["x", "y", "z"]) {
    expect(entry).toContain(`bound0.${field} = next${field}`);
  }
});

it("rewrites values but not labels in an inline record", () => {
  const data = finite
    .data()
    .replace(
      "InDomain == ",
      String.raw`InDomain == [x |-> x, Flip |-> y].x = x /\ `,
    );
  expect(finiteEntry(data)).toContain(
    "ObservedInDomain == [x |-> nextx, Flip |-> nexty].x = nextx",
  );
});

it("rejects either forbidden state even when the other rule permits it", () => {
  const { allowed } = readFinite(finite.data());
  expect(allowed({ x: true, y: false, z: 0 })).toBe(false);
  expect(allowed({ x: true, y: true, z: -1 })).toBe(false);
  expect(allowed({ x: true, y: true, z: 0 })).toBe(true);
});

it("preserves identifier and assignment text inside a quoted value", () => {
  const words = examples[2];
  const data = words.data();
  const read = predicate(data);
  const state = { x: `State := x' "ready"`, y: false, z: 1 };
  expect(words.entry(words.name, data)).toContain(
    `ObservedReady == ((x = ${JSON.stringify(state.x)})`,
  );
  expect(read("Ready")(state, state)).toBe(true);
  expect(read("Follow")(state, { ...state, y: true })).toBe(true);
  expect(read("Match")(state, state)).toBe(true);
  expect(read("AnyEmpty")(state, state)).toBe(false);
  expect(read("AllEmpty")(state, state)).toBe(true);
  expect(read("ChooseEmpty")(state, state)).toBe(false);
  expect(read("EqualInputs")(state, state)).toBe(true);
  expect(read("UnequalInputs")(state, state)).toBe(false);
  expect(read("ShortInputs")(state, state)).toBe(false);
  expect(read("NoMatch")(state, state)).toBe(false);
  const idle = { ...state, x: "idle", z: -1 };
  expect(read("Dispatch")(idle, { ...idle, x: state.x })).toBe(true);
  expect(read("Dispatch")(idle, { ...idle, z: 0 })).toBe(false);
});

const prepared = async (root: string) => {
  await prepareConformance(root);
  const inputs = conformanceChecks(root).filter(
    (check) => check.kind === "control" || check.phase === "initial",
  );
  const samples = await Promise.all(
    inputs.map(async (check) => ({
      data: await Deno.readTextFile(
        join(check.directory, `${check.module}Data.tla`),
      ),
      module: check.module,
      name: check.kind === "control" ? check.name : "clean",
    })),
  );
  expect(new Set(samples.map(({ data }) => data)).size).toBe(inputs.length);
  return (module: string, name = "clean") => {
    const sample = samples.find((s) => s.module === module && s.name === name);
    if (!sample) throw new Error(`Missing example: ${module} ${name}`);
    return sample.data;
  };
};

it("changes the initial level through English, not a patch to TLA", async () => {
  using root = tempDir();
  const sample = await prepared(root.path);
  const start = (fault?: string) =>
    readFinite(sample("FiniteSample", fault)).initial;
  expect(start()).toEqual({ x: false, y: false, z: 0 });
  expect(start("a different first level in English")).toEqual({
    x: false,
    y: false,
    z: 1,
  });
});

it("checks an extra self-loop from a state with no legal pause in Advance", async () => {
  using root = tempDir();
  const sample = await prepared(root.path);
  const state = { x: false, y: false, z: 0 };
  const moves = (name?: string) =>
    readFinite(sample("FiniteSample", name)).moves(state);
  const flip = { ...state, x: true };
  expect(moves()).toEqual([flip]);
  expect(moves("an unlisted self-loop")).toEqual([flip, state]);
});

it("detects changed choices, frames, domains and record filters", async () => {
  using root = tempDir();
  const sample = await prepared(root.path);
  const example = (name?: string) => predicate(sample("SymbolicSample", name));
  const read = example();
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
  expect(example("disjunction instead of conjunction")("Pick")(one, next)).toBe(
    true,
  );
  expect(example("a captured inner variable")("Nested")(state, state)).toBe(
    false,
  );

  expect(read("ScopedFilter")(wrong, wrong)).toBe(true);
  expect(read("ScopedFilter")(wrong, { ...wrong, x: false })).toBe(false);
  for (const name of ["a captured filter", "a captured projection"]) {
    expect(example(name)("ScopedFilter")(wrong, wrong)).toBe(false);
  }
  const swapped = { ...wrong, z: -1 };
  expect(read("ScopedIndex")(state, wrong)).toBe(true);
  expect(read("ScopedIndex")(state, swapped)).toBe(false);
  expect(example("a captured index")("ScopedIndex")(state, swapped)).toBe(true);

  const off = { ...one, x: false };
  expect(read("Allowed")(off)).toBe(true);
  expect(read("Allowed")(one)).toBe(false);
  expect(read("Allowed")(next)).toBe(true);
  for (const name of ["a partial record match", "a missing boolean"]) {
    expect(example(name)("Allowed")(off)).toBe(false);
  }
  expect(example("an inverted inequality")("Allowed")(one)).toBe(true);

  const words = (name?: string) => predicate(sample("WordSample", name));
  const outsider = { ...off, x: "unknown" };
  const idle = { ...swapped, x: "idle" };
  const clean = words();
  expect(clean("Allowed")(outsider)).toBe(false);
  expect(words("an unknown word")("Allowed")(outsider)).toBe(true);
  expect(clean("NoMatch")(idle, idle)).toBe(false);
  expect(words("a false match")("NoMatch")(idle, idle)).toBe(true);
  expect(
    words("one matching row instead of all")("UnequalInputs")(idle, idle),
  ).toBe(true);
});
