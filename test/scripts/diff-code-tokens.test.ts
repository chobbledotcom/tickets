import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  codeTokens,
  editCounts,
  formatTokenReport,
  parseNameStatus,
  tallyTokens,
} from "#scripts/diff-code-tokens.ts";

/** The tokens of one text, joined by spaces, so one string shows them all. */
const tokens = (path: string, text: string): string =>
  codeTokens(path, text).join(" ");

describe("codeTokens", () => {
  test("splits a script into code tokens and drops comments and imports", () => {
    const text = [
      'import { a } from "./a.ts";',
      'export { b } from "./b.ts";',
      "/** A doc comment. */",
      "// A line comment.",
      "export const c = a + 1; /* a block */",
      'const { d } = await import("./d.ts");',
    ].join("\n");
    expect(tokens("src/x.ts", text)).toBe("export const c = a + 1 ;");
  });

  test("keeps a variable statement whose value is not only an import", () => {
    expect(tokens("src/x.ts", 'const a = await import("./a.ts"), b = 1;')).toBe(
      'const a = await import ( "./a.ts" ) , b = 1 ;',
    );
  });

  test("gives the same tokens for the same code in any layout", () => {
    const oneLine = "const t = sum(a, b);";
    const wrapped = "const t = sum(\n  a,\n  b\n);";
    expect(codeTokens("src/x.ts", wrapped)).toEqual(
      codeTokens("src/x.ts", oneLine),
    );
  });

  test("keeps JSX text and drops JSX white space", () => {
    expect(tokens("src/x.tsx", "const p = <p>\n  Hello\n</p>;")).toBe(
      "const p = < p > Hello </ p > ;",
    );
  });

  test("parses .js and .jsx files as scripts", () => {
    expect(tokens("src/x.js", "// note\nlet a;")).toBe("let a ;");
    expect(tokens("src/x.jsx", "// note\nlet a;")).toBe("let a ;");
  });

  test("splits any other file into words and marks", () => {
    expect(tokens("src/locales/en/x.json", '{ "a_b": "C d." }')).toBe(
      '{ " a_b " : " C d . " }',
    );
    expect(tokens("README.md", "   ")).toBe("");
  });
});

describe("editCounts", () => {
  test("counts nothing for equal lists", () => {
    expect(editCounts(["a", "b"], ["a", "b"])).toEqual({
      added: 0,
      removed: 0,
    });
    expect(editCounts([], [])).toEqual({ added: 0, removed: 0 });
  });

  test("counts tokens added inside a list", () => {
    expect(
      editCounts(["f", "(", "a", ")"], ["f", "(", "a", ",", "b", ")"]),
    ).toEqual({ added: 2, removed: 0 });
  });

  test("counts a replaced token as one removed and one added", () => {
    expect(editCounts(["a", "x", "c"], ["a", "y", "c"])).toEqual({
      added: 1,
      removed: 1,
    });
  });

  test("counts a whole new or whole deleted file", () => {
    expect(editCounts([], ["a", "b", "c"])).toEqual({ added: 3, removed: 0 });
    expect(editCounts(["a", "b"], [])).toEqual({ added: 0, removed: 2 });
  });

  test("finds the shortest edit when the middle moves", () => {
    expect(
      editCounts(
        ["a", "b", "c", "a", "b", "b", "a"],
        ["c", "b", "a", "b", "a", "c"],
      ),
    ).toEqual({ added: 2, removed: 3 });
  });
});

describe("parseNameStatus", () => {
  test("reads every status into its old and new paths", () => {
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
  test("counts added tokens on the new area and removed on the old", () => {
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

  test("leaves out a binary file", () => {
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
  test("prints the src and test totals", () => {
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
