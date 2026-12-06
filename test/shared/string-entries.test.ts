import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stringEntries } from "#shared/string-entries.ts";

it("stringEntries keeps string values in iterable order", () => {
  const entries = new Map<number, unknown>([
    [2, "second"],
    [1, "first"],
  ]);

  expect(stringEntries(entries)).toEqual([
    [2, "second"],
    [1, "first"],
  ]);
});

it("stringEntries keeps empty strings", () => {
  expect(stringEntries([["empty", ""]])).toEqual([["empty", ""]]);
});

it("stringEntries drops non-string values", () => {
  expect(
    stringEntries([
      ["null", null],
      ["undefined", undefined],
      ["number", 0],
      ["boolean", false],
      ["bigint", 0n],
      ["symbol", Symbol("value")],
      ["object", {}],
      ["array", []],
    ]),
  ).toEqual([]);
});
