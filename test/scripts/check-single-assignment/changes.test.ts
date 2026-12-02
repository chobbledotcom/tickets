import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { branchFiles } from "#scripts/check-single-assignment/changes.ts";

/** One git answer, and the files that the branch added and changed. */
interface Case {
  added: string[];
  changed: string[];
  diff: string;
  name: string;
  untracked: string;
}

/* jscpd:ignore-start -- static data, not code */
const CASES: readonly Case[] = [
  {
    added: ["src/new.ts", "test/fresh.ts"],
    changed: ["src/new.ts", "src/old.ts", "test/fresh.ts"],
    diff: "A\tsrc/new.ts\nM\tsrc/old.ts\n",
    name: "reads an added, a modified, and an untracked file",
    untracked: "test/fresh.ts\n",
  },
  {
    added: [],
    changed: ["src/b.ts"],
    diff: "R087\tsrc/a.ts\tsrc/b.ts\n",
    name: "treats a rename as changed under its new path, not as new",
    untracked: "",
  },
  {
    added: ["src/b.ts"],
    changed: ["src/b.ts"],
    diff: "C100\tsrc/a.ts\tsrc/b.ts\n",
    name: "treats a copy as new under its new path",
    untracked: "",
  },
  {
    added: [],
    changed: [],
    diff: "D\tsrc/gone.ts\n",
    name: "leaves a deleted file out",
    untracked: "",
  },
  {
    added: [],
    changed: [],
    diff: "",
    name: "reads empty output as no files",
    untracked: "",
  },
];
/* jscpd:ignore-end */

describe("check-single-assignment branchFiles", () => {
  for (const { added, changed, diff, name, untracked } of CASES) {
    test(name, () => {
      const files = branchFiles(diff, untracked);
      expect([...files.added].toSorted()).toEqual(added);
      expect([...files.changed].toSorted()).toEqual(changed);
    });
  }

  test("throws on a status line that holds no path", () => {
    expect(() => branchFiles("M\n", "")).toThrow("no path");
  });
});
