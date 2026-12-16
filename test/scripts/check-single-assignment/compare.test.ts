import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type FileScan,
  treeCounts,
  treeFindings,
} from "#scripts/check-single-assignment/compare.ts";
import {
  MUTATIONS,
  type Site,
} from "#scripts/check-single-assignment/rules.ts";

const LET = MUTATIONS["let-declaration"];
const PUSH = MUTATIONS["array-mutator"];

const letSite = (line: number): Site => ({ kind: "let-declaration", line });
const pushSite = (line: number): Site => ({ kind: "array-mutator", line });

const file = (path: string, sites: Site[] = []): FileScan => ({
  file: path,
  markerProblems: [],
  sites,
});

/** The finding for a tree above its record. */
const raised = (count: number, recorded: number): string =>
  `src [raised]: holds ${count} unmarked site(s), more than the ${recorded} recorded — convert the sites that the branch added, or mark a site that must stay`;

/** The finding for a tree below its record. */
const improved = (count: number, recorded: number): string =>
  `src [improved]: holds ${count} unmarked site(s), fewer than the ${recorded} recorded — run \`deno task check:single-assignment --update\` to record the count`;

const letFinding = (rule: string, suffix = ""): string =>
  `src/a.ts:${rule === "new-file" ? 2 : 1} [${rule}]: ${LET.problem}${suffix} — ${LET.fix}`;

/** One comparison of the `src` tree, which holds one file, `src/a.ts`. The
 * `test` tree holds one clean file. */
interface Case {
  accepted: Record<string, number>;
  added?: string[];
  changed?: string[];
  expected: string[];
  name: string;
  sites: Site[];
}

/** The findings of one case. */
const findingsOf = ({ accepted, added = [], changed = [], sites }: Case) =>
  treeFindings({
    accepted,
    added: new Set(added),
    changed: new Set(changed),
    scans: [
      { files: [file("src/a.ts", sites)], tree: "src" },
      { files: [file("test/a.ts")], tree: "test" },
    ],
  });

/* jscpd:ignore-start -- static data, not code */
const CASES: readonly Case[] = [
  {
    accepted: { src: 1, test: 0 },
    expected: [],
    name: "passes a tree at its recorded count",
    sites: [letSite(1)],
  },
  {
    accepted: { src: 1, test: 0 },
    changed: ["src/a.ts"],
    expected: [
      raised(2, 1),
      `src/a.ts:1 [let-declaration]: ${LET.problem} — ${LET.fix}`,
      `src/a.ts:4 [array-mutator]: ${PUSH.problem} — ${PUSH.fix}`,
    ],
    name: "fails a tree above its count and lists sites in changed files",
    sites: [letSite(1), pushSite(4)],
  },
  {
    accepted: { src: 0, test: 0 },
    changed: ["src/other.ts"],
    expected: [raised(1, 0)],
    name: "lists no site of a file that did not change",
    sites: [letSite(1)],
  },
  {
    accepted: { src: 3, test: 0 },
    expected: [improved(1, 3)],
    name: "asks for the record when a tree fell below its count",
    sites: [letSite(1)],
  },
  {
    accepted: { src: 5, test: 0 },
    added: ["src/a.ts"],
    changed: ["src/a.ts"],
    expected: [improved(1, 5), letFinding("new-file", " in a new file")],
    name: "fails each site of a new file even when the tree is within its count",
    sites: [letSite(2)],
  },
  {
    accepted: { src: 0, test: 0 },
    added: ["src/a.ts"],
    changed: ["src/a.ts"],
    expected: [raised(1, 0), letFinding("new-file", " in a new file")],
    name: "names a new file's sites once when the tree also rose",
    sites: [letSite(2)],
  },
  {
    accepted: { src: 0, test: 0 },
    added: ["src/a.ts"],
    changed: ["src/a.ts"],
    expected: [],
    name: "passes a new file that holds no site",
    sites: [],
  },
  {
    accepted: { test: 0 },
    expected: [raised(1, 0)],
    name: "reads a tree that the record leaves out as a record of zero",
    sites: [letSite(1)],
  },
];
/* jscpd:ignore-end */

describe("check-single-assignment treeCounts", () => {
  it("counts the unmarked sites of each tree, zero for a clean tree", () => {
    const files = [file("src/a.ts", [letSite(1), pushSite(2)]), file("b.ts")];
    expect(
      treeCounts([
        { files, tree: "src" },
        { files: [file("test/a.ts", [letSite(1)])], tree: "test" },
        { files: [], tree: "cli" },
      ]),
    ).toEqual({ cli: 0, src: 2, test: 1 });
  });
});

describe("check-single-assignment treeFindings", () => {
  for (const comparison of CASES) {
    it(comparison.name, () => {
      expect(findingsOf(comparison)).toEqual(comparison.expected);
    });
  }

  it("reports each marker problem with its file and line", () => {
    const marker = {
      fix: "delete the marker",
      line: 7,
      problem: "marker covers no site",
      rule: "unused-marker",
    } as const;
    expect(
      treeFindings({
        accepted: { src: 0 },
        added: new Set(),
        changed: new Set(),
        scans: [
          {
            files: [{ ...file("src/a.ts"), markerProblems: [marker] }],
            tree: "src",
          },
        ],
      }),
    ).toEqual([
      "src/a.ts:7 [unused-marker]: marker covers no site — delete the marker",
    ]);
  });

  it("throws when the record holds a tree nobody scans", () => {
    expect(() =>
      findingsOf({
        accepted: { src: 0, test: 0, vendor: 0 },
        expected: [],
        name: "",
        sites: [],
      }),
    ).toThrow(
      "scripts/check-single-assignment/counts.json names a tree that the check does not read: vendor",
    );
  });

  it("treats inherited Object.prototype tree names without an own entry as zero", () => {
    expect(
      treeFindings({
        accepted: {},
        added: new Set(),
        changed: new Set(),
        scans: [{ files: [file("toString/a.ts")], tree: "toString" }],
      }),
    ).toEqual([]);
    expect(
      treeFindings({
        accepted: {},
        added: new Set(),
        changed: new Set(),
        scans: [
          {
            files: [file("constructor/a.ts", [letSite(1)])],
            tree: "constructor",
          },
        ],
      }),
    ).toEqual([
      "constructor [raised]: holds 1 unmarked site(s), more than the 0 recorded — convert the sites that the branch added, or mark a site that must stay",
    ]);
  });
});
