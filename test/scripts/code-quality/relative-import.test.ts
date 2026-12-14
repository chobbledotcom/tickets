import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { detectRelativeImport } from "#test/scripts/code-quality/relative-import.ts";
import { testCases } from "#test-utils/test-cases.ts";

describe("detectRelativeImport", () => {
  const detect = (contents: string): string[] =>
    detectRelativeImport("src/a.ts", contents);

  const violation = (snippet: string): string[] => [
    `src/a.ts:1: ${snippet}... (use a # alias instead of a ../ relative import)`,
  ];

  it("flags a single-line dynamic import", () => {
    expect(detect('const mod = await import("../b.ts");')).toEqual(
      violation('import("../b.ts"'),
    );
  });

  const staticImports: readonly (readonly [string, string])[] = [
    ["flags a side-effect import", 'import "../b.ts";'],
    ["flags a static named import", 'import { x } from "../b.ts";'],
    ["flags a static default import", 'import x from "../b.ts";'],
    ["flags a static namespace import", 'import * as ns from "../b.ts";'],
    ["flags a static type-only import", 'import type { Foo } from "../b.ts";'],
    ["flags the ./../ form", 'import { x } from "./../b.ts";'],
    [
      "flags a named re-export from a parent path",
      'export { x } from "../b.ts";',
    ],
    [
      "flags a namespace re-export from a parent path",
      'export * from "../b.ts";',
    ],
    [
      "flags a type-only re-export from a parent path",
      'export type { Foo } from "../b.ts";',
    ],
  ];
  for (const [name, source] of staticImports) {
    it(name, () => {
      expect(detect(source)).toEqual(violation(source.replace(/;$/, "")));
    });
  }

  testCases(
    [
      [
        "flags a multi-line dynamic import whose specifier is on the next line",
        [
          [
            "const x = 1;",
            "const mod = await import(",
            '  "../setup.ts"',
            ");",
          ].join("\n"),
        ],
        [
          'src/a.ts:2: import( "../setup.ts"... (use a # alias instead of a ../ relative import)',
        ],
      ],
      [
        "flags a dynamic import with whitespace and blank lines between",
        [["const mod = await import(", "", '  "../setup.ts"', ");"].join("\n")],
        violation('import( "../setup.ts"'),
      ],
      [
        "flags a dynamic import with a comment between import( and the specifier",
        [
          [
            "const mod = await import(",
            "  // a comment",
            '  "../setup.ts"',
            ");",
          ].join("\n"),
        ],
        violation('import( "../setup.ts"'),
      ],
      [
        "flags a dynamic import with a block comment between import( and the specifier",
        [
          [
            "const mod = await import(",
            "  /* a comment that",
            "     spans lines */",
            '  "../setup.ts"',
            ");",
          ].join("\n"),
        ],
        violation('import( "../setup.ts"'),
      ],
    ],
    detect,
  );

  testCases(
    [
      [
        "flags a multi-line static import whose `from` is on a new line",
        [["import { x }", '  from "../b.ts";'].join("\n")],
        violation('import { x } from "../b.ts"'),
      ],
      [
        "flags a multi-line static import whose specifier is on a new line",
        [["import { x } from", '  "../b.ts";'].join("\n")],
        violation('import { x } from "../b.ts"'),
      ],
      [
        "flags a multi-line static import with a comment between `from` and the specifier",
        [["import { x } from", "  // a comment", '  "../b.ts";'].join("\n")],
        violation('import { x } from "../b.ts"'),
      ],
    ],
    detect,
  );

  it("reports every offending import, not just the first", () => {
    expect(detect('import "../a.ts";\nimport { y } from "../b.ts";')).toEqual([
      'src/a.ts:1: import "../a.ts"... (use a # alias instead of a ../ relative import)',
      'src/a.ts:2: import { y } from "../b.ts"... (use a # alias instead of a ../ relative import)',
    ]);
  });

  testCases(
    [
      ["does not flag a sibling side-effect import", ['import "./b.ts";'], []],
      [
        "does not flag a sibling named import",
        ['import { x } from "./b.ts";'],
        [],
      ],
      [
        "does not flag a # alias import",
        ['import { x } from "#shared/b.ts";'],
        [],
      ],
      ["does not flag a package import", ['import { x } from "valibot";'], []],
      [
        "does not flag a multi-line package dynamic import",
        [["const mod = await import(", '  "valibot"', ");"].join("\n")],
        [],
      ],
      [
        'does not flag `from "../x"` inside a line comment',
        ['// from "../b.ts"', '// import { x } from "../b.ts";'],
        [],
      ],
      [
        'does not flag `from "../x"` inside a block comment',
        ['/* from "../b.ts" */', '/*\n import { x } from "../b.ts";\n*/'],
        [],
      ],
      [
        'does not flag `from "../x"` inside a string literal',
        [
          "const c = 'from \"../b.ts\"';",
          'const c = "import { x } from \\"../b.ts\\";";',
          'const c = `import { x } from "../b.ts";`;',
        ],
        [],
      ],
      [
        "does not flag a template specifier whose static prefix is not parent-walking",
        ["import `./${x}`;", "import `pages/${x}`;"],
        [],
      ],
      [
        "returns no violations for code without imports",
        ["const x = 1;\n", ""],
        [],
      ],
      [
        "does not flag a static import whose bindings run to end of file without a specifier",
        ["import { x }", "import { x } from"],
        [],
      ],
      [
        "does not flag a static import whose `from` is not followed by a string literal",
        ["import { x } from something;"],
        [],
      ],
      [
        "does not flag a dynamic import whose paren body closes without a string specifier",
        ["const mod = await import(foo);"],
        [],
      ],
      [
        "does not flag a dynamic import whose first argument is a malformed string",
        ['const mod = await import("../broken\\'],
        [],
      ],
      [
        "does not flag a specifier shorter than five characters",
        ['import ".";'],
        [],
      ],
    ],
    detect,
  );

  it("does not flag a re-export from a sibling or package", () => {
    expect(detect('export { x } from "./b.ts";')).toEqual([]);
    expect(detect('export { x } from "valibot";')).toEqual([]);
  });

  const templateImports: readonly (readonly [string, string, string])[] = [
    [
      "flags a side-effect import with a parent-walking template prefix",
      "import `../pages/${name}.ts`;",
      "import `../pages/",
    ],
    [
      "flags a dynamic import with a parent-walking template prefix",
      "const mod = await import(`../pages/${name}.ts`);",
      "import(`../pages/",
    ],
    [
      "flags a static import with a parent-walking template specifier",
      "import { x } from `../pages/${name}.ts`;",
      "import { x } from `../pages/",
    ],
  ];
  for (const [name, source, snippet] of templateImports) {
    it(name, () => {
      expect(detect(source)).toEqual(violation(snippet));
    });
  }

  it("does not flag a template specifier without a parent-walking prefix", () => {
    expect(detect("import `./pages/${name}.ts`;")).toEqual([]);
    expect(detect("import { x } from `pages/${name}.ts`;")).toEqual([]);
  });
});
