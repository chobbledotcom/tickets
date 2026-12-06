import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findImportIssues } from "#scripts/check-imports/rules.ts";
import { ALIASES, messages } from "./fixtures.ts";

describe("findImportIssues", () => {
  it("leaves an import beside a re-export of the same module alone", () => {
    const source = 'import { a } from "#types";\nexport { b } from "#types";\n';
    expect(messages(source)).toEqual([]);
  });

  it("flags one module imported by two statements", () => {
    const source =
      'import type { A } from "#types";\nimport { b } from "#types";\n';
    expect(messages(source)).toEqual([
      'imports "#types" again — merge into one statement, marking the type-only names with an inline `type`',
    ]);
  });

  it("flags an empty named import beside another named import", () => {
    const source =
      'import {} from "#types";\nimport { value } from "#types";\n';
    expect(messages(source)).toEqual([
      'imports "#types" again — merge into one statement, marking the type-only names with an inline `type`',
    ]);
  });

  it("points the split-import finding at the second statement", () => {
    const source =
      'import type { A } from "#types";\nimport { b } from "#types";\n';
    expect(findImportIssues("sample.ts", source, ALIASES)[0]?.line).toBe(2);
  });

  it("accepts a namespace import beside named ones", () => {
    const source =
      'import * as t from "#types";\nimport { b } from "#types";\n';
    expect(messages(source)).toEqual([]);
  });

  for (const [name, source, expected] of [
    [
      "accepts one module imported once",
      'import { a, type B } from "#types";\n',
      [],
    ],
    [
      "flags a module spelled longer than its alias allows",
      'import { a } from "#shared/db/client.ts";\n',
      ['imports "#shared/db/client.ts" — write "#db/client.ts" instead'],
    ],
    [
      "flags a whole-module alias spelled out as a path",
      'import { a } from "#shared/types.ts";\n',
      ['imports "#shared/types.ts" — write "#types" instead'],
    ],
    [
      "accepts a module already spelled its shortest way",
      'import { a } from "#db/client.ts";\n',
      [],
    ],
  ] as const) {
    it(name, () => {
      expect(messages(source)).toEqual([...expected]);
    });
  }

  it("leaves package, relative, and unknown specifiers alone", () => {
    for (const source of [
      'import { expect } from "@std/expect";\n',
      'import { a } from "./sibling.ts";\n',
      'import { a } from "#unknown/x.ts";\n',
    ]) {
      expect(messages(source)).toEqual([]);
    }
  });

  it("reports both kinds of issue in line order", () => {
    const source = [
      'import { a } from "#shared/db/client.ts";',
      'import type { B } from "#types";',
      'import { c } from "#types";',
      "",
    ].join("\n");
    expect(
      findImportIssues("sample.ts", source, ALIASES).map((issue) => issue.line),
    ).toEqual([1, 3]);
  });
});
