import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  codeTokens,
  editCounts,
  formatTokenReport,
  parseNameStatus,
  tallyTokens,
} from "#scripts/diff-code-tokens.ts";

/** One file text and the code tokens it holds, joined by spaces. */
type TokenCase = { name: string; path: string; text: string; tokens: string };

/* jscpd:ignore-start -- static data, not code */
const TOKEN_CASES: readonly TokenCase[] = [
  {
    name: "drops comments, imports, re-exports and import bindings",
    path: "src/x.ts",
    text: [
      'import { a } from "./a.ts";',
      'export { b } from "./b.ts";',
      "/** A doc comment. */",
      "// A line comment.",
      "export const c = a + 1; /* a block */",
      'const { d } = await import("./d.ts");',
    ].join("\n"),
    tokens: "export const c = a + 1 ;",
  },
  {
    name: "keeps a variable statement whose value is not only an import",
    path: "src/x.ts",
    text: 'const a = await import("./a.ts"), b = 1;',
    tokens: 'const a = await import ( "./a.ts" ) , b = 1 ;',
  },
  {
    name: "gives the same tokens for a call wrapped over several lines",
    path: "src/x.ts",
    text: "const t = sum(\n  a,\n  b\n);",
    tokens: "const t = sum ( a , b ) ;",
  },
  {
    name: "keeps JSX text and drops JSX white space",
    path: "src/x.tsx",
    text: "const p = <p>\n  Hello\n</p>;",
    tokens: "const p = < p > Hello </ p > ;",
  },
  {
    name: "parses a .js file as a script",
    path: "src/x.js",
    text: "// note\nlet a;",
    tokens: "let a ;",
  },
  {
    name: "parses a .jsx file as a script",
    path: "src/x.jsx",
    text: "// note\nlet a;",
    tokens: "let a ;",
  },
  {
    name: "splits any other file into words and marks",
    path: "src/locales/en/x.json",
    text: '{ "a_b": "C d." }',
    tokens: '{ " a_b " : " C d . " }',
  },
  {
    name: "finds no token in a file of white space",
    path: "README.md",
    text: "   ",
    tokens: "",
  },
  {
    name: "treats an extensionless file named ts as plain text",
    path: "ts",
    text: "// note\nhello",
    tokens: "/ / note hello",
  },
  {
    name: "treats an extensionless file named constructor as plain text",
    path: "constructor",
    text: "// note\nhello",
    tokens: "/ / note hello",
  },
  {
    name: "treats a file whose extension matches an Object.prototype key as plain text",
    path: "README.toString",
    text: "// note\nhello",
    tokens: "/ / note hello",
  },
];
/* jscpd:ignore-end */

describe("codeTokens", () => {
  for (const { name, path, text, tokens } of TOKEN_CASES) {
    it(name, () => {
      expect(codeTokens(path, text).join(" ")).toBe(tokens);
    });
  }
});

/** Two token lists, as space-separated words, and the edit between them. */
type EditCase = {
  added: number;
  after: string;
  before: string;
  name: string;
  removed: number;
};

/* jscpd:ignore-start -- static data, not code */
const EDIT_CASES: readonly EditCase[] = [
  { added: 0, after: "a b", before: "a b", name: "equal lists", removed: 0 },
  { added: 0, after: "", before: "", name: "two empty lists", removed: 0 },
  {
    added: 2,
    after: "f ( a , b )",
    before: "f ( a )",
    name: "tokens added inside a list",
    removed: 0,
  },
  {
    added: 1,
    after: "a y c",
    before: "a x c",
    name: "a replaced token",
    removed: 1,
  },
  { added: 3, after: "a b c", before: "", name: "a new file", removed: 0 },
  { added: 0, after: "", before: "a b", name: "a deleted file", removed: 2 },
  {
    added: 2,
    after: "c b a b a c",
    before: "a b c a b b a",
    name: "the shortest edit when the middle moves",
    removed: 3,
  },
];
/* jscpd:ignore-end */

const wordsOf = (text: string): string[] =>
  text === "" ? [] : text.split(" ");

describe("editCounts", () => {
  for (const { added, after, before, name, removed } of EDIT_CASES) {
    it(`counts ${name}`, () => {
      expect(editCounts(wordsOf(before), wordsOf(after))).toEqual({
        added,
        removed,
      });
    });
  }
});

describe("parseNameStatus", () => {
  it("reads every status into its old and new paths", () => {
    const text = [
      "M\tsrc/a.ts",
      "A\tsrc/b.ts",
      "D\tsrc/c.ts",
      "R087\tsrc/d.ts\ttest/d.ts",
      "C100\tsrc/e.ts\tsrc/f.ts",
      "",
    ].join("\n");
    expect(parseNameStatus(text)).toEqual([
      { newPath: "src/a.ts", oldPath: "src/a.ts" },
      { newPath: "src/b.ts", oldPath: undefined },
      { newPath: undefined, oldPath: "src/c.ts" },
      { newPath: "test/d.ts", oldPath: "src/d.ts" },
      { newPath: "src/f.ts", oldPath: "src/e.ts" },
    ]);
  });
});

describe("tallyTokens", () => {
  it("counts added tokens on the new area and removed on the old", () => {
    const tallies = tallyTokens([
      {
        newPath: "src/a.ts",
        newText: "let a = 2;",
        oldPath: "src/a.ts",
        oldText: "let a = 1;",
      },
      {
        newPath: "test/b.ts",
        newText: "let b;",
        oldPath: undefined,
        oldText: undefined,
      },
      {
        newPath: undefined,
        newText: undefined,
        oldPath: "scripts/c.ts",
        oldText: "let c;",
      },
    ]);
    expect(tallies).toEqual({
      other: { added: 0, removed: 3 },
      src: { added: 1, removed: 1 },
      test: { added: 3, removed: 0 },
    });
  });

  it("leaves out a binary file", () => {
    const tallies = tallyTokens([
      {
        newPath: "src/a.png",
        newText: "PNG\0data",
        oldPath: "src/a.png",
        oldText: "PNG\0old",
      },
      {
        newPath: "src/b.png",
        newText: "text",
        oldPath: "src/b.png",
        oldText: "PNG\0old",
      },
    ]);
    expect(tallies.src).toEqual({ added: 0, removed: 0 });
  });
});

describe("formatTokenReport", () => {
  it("prints the src and test totals", () => {
    expect(
      formatTokenReport({
        other: { added: 9, removed: 9 },
        src: { added: 5, removed: 2 },
        test: { added: 1, removed: 0 },
      }),
    ).toBe(
      [
        "Code tokens changed (added + removed). Comments, imports and layout do not count:",
        "  src : 7 (+5 -2)",
        "  test: 1 (+1 -0)",
      ].join("\n"),
    );
  });
});
