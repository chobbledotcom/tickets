import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import type { Counts } from "#scripts/check-runner.ts";
import { guardFindings } from "#scripts/registry-ratchet/merge-base.ts";

const WORDS = {
  guide: "the guide",
  risenFix: "remove the imports that the branch added",
  unfundedFix: "free the same count in other files",
  unit: "counted imports",
};

const findings = (base: Counts | undefined, now: Counts): string[] =>
  guardFindings(base, now, WORDS);

describe("guardFindings", () => {
  test("compares nothing when the base holds no registry", () => {
    expect(findings(undefined, { "test/a.ts": 9 })).toEqual([]);
  });

  test("passes a registry that equals the base", () => {
    expect(findings({ "test/a.ts": 2 }, { "test/a.ts": 2 })).toEqual([]);
  });

  test("passes a registry that falls or drops a file", () => {
    expect(
      findings({ "test/a.ts": 2, "test/b.ts": 1 }, { "test/a.ts": 1 }),
    ).toEqual([]);
  });

  test("fails an entry that rises above the base, in the guard's words", () => {
    expect(findings({ "test/a.ts": 2 }, { "test/a.ts": 3 })).toEqual([
      "test/a.ts [risen]: holds 3 counted imports, more than the 2 on the merge base — remove the imports that the branch added",
    ]);
  });

  test("fails a new entry that nothing pays for", () => {
    expect(
      findings({ "test/a.ts": 2 }, { "test/a.ts": 2, "test/new.ts": 1 }),
    ).toEqual([
      "test/new.ts [unfunded]: is a new entry with 1 counted imports, and the branch frees 0 for 1 new — free the same count in other files",
    ]);
  });

  test("passes a split whose new entries fit inside the count that the branch frees", () => {
    expect(
      findings({ "test/big.ts": 4 }, { "test/one.ts": 2, "test/two.ts": 2 }),
    ).toEqual([]);
  });

  test("passes a new entry paid for by a fall in another entry", () => {
    expect(
      findings({ "test/a.ts": 3 }, { "test/a.ts": 1, "test/new.ts": 2 }),
    ).toEqual([]);
  });

  test("fails every new entry when the new counts exceed the freed count, in sorted order", () => {
    const found = findings(
      { "test/a.ts": 1 },
      { "test/y.ts": 1, "test/z.ts": 1 },
    );
    expect(found.map((line) => line.split(" ")[0])).toEqual([
      "test/y.ts",
      "test/z.ts",
    ]);
  });
});
