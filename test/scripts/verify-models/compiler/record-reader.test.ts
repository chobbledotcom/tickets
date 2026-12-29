import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  definitions,
  members,
  recordPages,
  records,
} from "#test/scripts/verify-models/support/tla-data.ts";

const table = (row: string) => `Facts == Part
Part == {Sample}
FactsPages == <<Block>>
Block == <<Sample>>
Sample == ${row}`;

it("keeps quoted record syntax and reads the signed integer limits", () => {
  const label =
    'TRUE, false, [ok |-> "x"], {"key":1} \\* (* *)\n\t\f\r\u2028\u2029';
  const quoted = JSON.stringify(label);
  const data = table(
    `[label |-> ${quoted}, ok |-> TRUE, other |-> FALSE, low |-> -9007199254740991, high |-> 9007199254740991, zero |-> -0]`,
  );
  const read = definitions(`${data}\nLabels == {${quoted}, ""}`);
  const fact = {
    high: Number.MAX_SAFE_INTEGER,
    label,
    low: Number.MIN_SAFE_INTEGER,
    ok: true,
    other: false,
    zero: 0,
  };
  expect(records(read, "Facts")).toEqual([fact]);
  expect(recordPages(read, "Facts")).toEqual([[fact]]);
  expect(members(read, "Labels")).toEqual([label, ""]);
});

it("refuses non-scalar values, JSON booleans, and numbers outside the checker grammar", () => {
  for (const value of [
    "null",
    "true",
    "false",
    "01",
    "+1",
    "1e2",
    "1.0",
    "1.5",
    "0x10",
    "-9007199254740992",
    "9007199254740992",
    "[n |-> 1]",
  ]) {
    const data = table(`[ok |-> ${value}]`);
    for (const read of [records, recordPages]) {
      expect(() => read(data, "Facts")).toThrow(v.ValiError);
    }
  }
});

it("rejects non-string names, invalid wrappers, and duplicate definitions", () => {
  expect(() => members("Labels == {1}", "Labels")).toThrow(/string/i);
  expect(() => members("Labels == <<>>", "Labels")).toThrow("Labels");
  const base = table("[n |-> 1]");
  expect(() => records(`${base}\nSample == [n |-> 2]`, "Facts")).toThrow(
    "Sample",
  );
  expect(() => recordPages(`${base}\nBlock == <<>>`, "Facts")).toThrow("Block");
});

it("requires one complete record with a unique name for each field", () => {
  for (const [row, error] of [
    ['["ok": 1]', /Invalid checker field/],
    ['["ok" |-> TRUE]', /Invalid checker field/],
    ["[TRUE |-> 1]", /Invalid checker field/],
    ["[ok: 1]", /Expected \|->/],
    ["[ok |-> TRUE, ok |-> FALSE]", /Duplicate checker field: ok/],
    ["[ok |-> 1 other |-> 2]", /Unexpected token/],
    ["[ok |-> 1,]", /Invalid checker field/],
    ["[ok |-> 1], [ok |-> 2]", /after checker record/],
    [String.raw`[ok |-> "\u0041"]`, /Invalid string escape/],
  ] as const) {
    const read = definitions(table(row));
    expect(() => records(read, "Facts")).toThrow(error);
    expect(() => recordPages(read, "Facts")).toThrow(error);
  }
});
