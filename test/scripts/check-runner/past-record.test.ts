import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findingsPastRecord, type RecordWords } from "#scripts/check-runner.ts";
import { REGISTRIES } from "#scripts/registry-ratchet/registries.ts";

const words: RecordWords = {
  clean: "holds nothing",
  fewer: (count, recorded) =>
    `holds ${count}, fewer than the recorded ${recorded}`,
  name: "test-internals",
};

const past = (item: { line: number }) => ({
  fix: "fix it",
  line: item.line,
  problem: "past the record",
  rule: "past",
});

const items = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ line: index + 10 }));

/** The findings for a file that holds `count` items and records `recorded`
 * (null for no entry). */
const findings = (count: number, recorded: number | null) =>
  findingsPastRecord(
    "f.ts",
    items(count),
    recorded === null ? {} : { "f.ts": recorded },
    words,
    past,
  );

/** One finding of the shape that the helper reports. */
const finding = (rule: string, fix: string, problem: string) => ({
  fix,
  line: 1,
  problem,
  rule,
});

/** Each case: how many items the file holds, what it records (null for no
 * entry), and the lines of the findings that the helper reports. */
const LINE_CASES: Record<string, [number, number | null, number[]]> = {
  "fails every item of a file that has no entry": [1, null, [10]],
  "fails the items past the recorded count, in order": [3, 1, [11, 12]],
  "passes a file that holds its recorded count": [2, 2, []],
  "says nothing about an empty file with no entry": [0, null, []],
};

describe("findingsPastRecord", () => {
  for (const [name, [count, recorded, lines]] of Object.entries(LINE_CASES)) {
    it(name, () => {
      expect(findings(count, recorded).map(({ line }) => line)).toEqual(lines);
    });
  }

  it("asks for the entry of an empty file to go", () => {
    expect(findings(0, 2)).toEqual([
      finding(
        "stale-entry",
        `delete the entry in ${REGISTRIES["test-internals"].file}`,
        "holds nothing",
      ),
    ]);
  });

  it("asks for the record when the count has fallen", () => {
    expect(findings(1, 3)).toEqual([
      finding(
        "improved",
        "run `deno task check:test-internals --update` to record the count",
        "holds 1, fewer than the recorded 3",
      ),
    ]);
  });

  it("ignores inherited Object.prototype keys in accepted counts", () => {
    expect(findingsPastRecord("toString", [], {}, words, past)).toEqual([]);
    expect(
      findingsPastRecord("constructor", items(1), {}, words, past),
    ).toEqual([past({ line: 10 })]);
  });
});
