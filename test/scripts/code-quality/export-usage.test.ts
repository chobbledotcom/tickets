import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  extractExports,
  findTestOnlyExportViolations,
  importedSymbolsOf,
  isPrimarilyReExportModule,
  isSymbolImported,
  isUsedInProductionCode,
  isUsedInSameFile,
  isUsedInTests,
} from "#test/scripts/code-quality/export-usage.ts";

const mapOf = (entries: [string, string][]): Map<string, string> =>
  new Map(entries);

describe("extractExports", () => {
  it("captures const, let, function, async function and class exports", () => {
    const content = [
      "export const foo = 1;",
      "export let bar = 2;",
      "export function baz() {}",
      "export async function qux() {}",
      "export class Cls {}",
    ].join("\n");
    expect(extractExports(content)).toEqual([
      "foo",
      "bar",
      "baz",
      "qux",
      "Cls",
    ]);
  });

  it("ignores re-exports", () => {
    expect(extractExports('export { x } from "./y.ts";')).toEqual([]);
  });

  it("returns an empty list when there are no exports", () => {
    expect(extractExports("const internal = 1;")).toEqual([]);
  });
});

describe("isUsedInSameFile", () => {
  it("detects a usage beyond the export definition line", () => {
    const content = "export const foo = 1;\nfoo();\nconst other = 2;";
    expect(isUsedInSameFile("foo", content)).toBe(true);
  });

  it("detects property-access usage", () => {
    expect(isUsedInSameFile("foo", "export const foo = {};\nfoo.bar;")).toBe(
      true,
    );
  });

  it("returns false when only the definition line mentions the symbol", () => {
    expect(isUsedInSameFile("foo", "export const foo = 1;")).toBe(false);
  });

  it("returns false when the symbol never appears", () => {
    expect(isUsedInSameFile("foo", "const bar = 1;\nbar();")).toBe(false);
  });
});

describe("isSymbolImported", () => {
  it("detects a named import", () => {
    expect(isSymbolImported("foo", 'import { foo, bar } from "./x.ts";')).toBe(
      true,
    );
  });

  it("returns false when the symbol is only defined, not imported", () => {
    expect(isSymbolImported("foo", "const foo = 1;")).toBe(false);
  });

  it("returns false when a different symbol is imported", () => {
    expect(isSymbolImported("foo", 'import { bar } from "./x.ts";')).toBe(
      false,
    );
  });

  it("detects a destructured dynamic import", () => {
    expect(
      isSymbolImported(
        "foo",
        'const { foo: renamed } = await import("./x.ts");',
      ),
    ).toBe(true);
  });

  it("returns false when a dynamic import destructures other symbols", () => {
    expect(
      isSymbolImported("foo", 'const { bar } = await import("./x.ts");'),
    ).toBe(false);
  });

  it("detects a lazyExport route-table entry by its quoted name", () => {
    expect(
      isSymbolImported(
        "routeFoo",
        'lazyExport(() => import("#features/foo.ts"), "routeFoo"),',
      ),
    ).toBe(true);
  });

  it("detects a lazyExport entry split across lines", () => {
    expect(
      isSymbolImported(
        "routeFoo",
        'lazyExport(\n  () => import("#features/foo.ts"),\n  "routeFoo",\n),',
      ),
    ).toBe(true);
  });

  it("does not count an alias target as usage of an unrelated export", () => {
    expect(
      isSymbolImported(
        "renamed",
        'const { foo: renamed } = await import("./x.ts");',
      ),
    ).toBe(false);
    expect(
      isSymbolImported("baz", 'import { bar as baz } from "./x.ts";'),
    ).toBe(false);
  });

  it("reads through an inline type keyword to the imported name", () => {
    expect(
      isSymbolImported("Foo", 'import { type Foo, bar } from "./x.ts";'),
    ).toBe(true);
  });
});

describe("importedSymbolsOf", () => {
  it("collects each import item's source-side name across the corpus", () => {
    const corpus = mapOf([
      ["a.ts", 'import { foo, bar as baz } from "./x.ts";\nconst y = 1;'],
      ["b.ts", 'import {\n  quux,\n} from "./y.ts";'],
    ]);
    expect(importedSymbolsOf(corpus)).toEqual(new Set(["bar", "foo", "quux"]));
  });

  it("ignores words outside import clauses, matching isSymbolImported", () => {
    const corpus = mapOf([["a.ts", "const loose = 1;\nexport { loose };"]]);
    expect(importedSymbolsOf(corpus).has("loose")).toBe(false);
    expect(isSymbolImported("loose", "const loose = 1;")).toBe(false);
  });

  it("collects symbols pulled in via destructured dynamic imports", () => {
    const corpus = mapOf([
      ["a.ts", 'const { lazyThing } = await import("./x.ts");'],
    ]);
    expect(importedSymbolsOf(corpus)).toEqual(new Set(["lazyThing"]));
  });

  it("collects only the source-side name of an aliased dynamic import", () => {
    const corpus = mapOf([
      ["a.ts", 'const { foo: renamed } = await import("./x.ts");'],
    ]);
    expect(importedSymbolsOf(corpus)).toEqual(new Set(["foo"]));
  });

  it("tokenizes a corpus only once, serving repeat queries from the cache", () => {
    const corpus = mapOf([["a.ts", 'import { once } from "./x.ts";']]);
    expect(importedSymbolsOf(corpus)).toBe(importedSymbolsOf(corpus));
  });
});

describe("isUsedInProductionCode", () => {
  it("true when used within the same source file", () => {
    expect(
      isUsedInProductionCode(
        "foo",
        "a.ts",
        mapOf([["a.ts", "export const foo = 1;\nfoo();"]]),
        mapOf([]),
      ),
    ).toBe(true);
  });

  it("true when imported by another .ts source", () => {
    expect(
      isUsedInProductionCode(
        "foo",
        "a.ts",
        mapOf([
          ["a.ts", "export const foo = 1;"],
          ["b.ts", 'import { foo } from "./a.ts";'],
        ]),
        mapOf([]),
      ),
    ).toBe(true);
  });

  it("true when imported by a .tsx template", () => {
    expect(
      isUsedInProductionCode(
        "foo",
        "a.ts",
        mapOf([["a.ts", "export const foo = 1;"]]),
        mapOf([["t.tsx", 'import { foo } from "./a.ts";']]),
      ),
    ).toBe(true);
  });

  it("false when used nowhere in production", () => {
    expect(
      isUsedInProductionCode(
        "foo",
        "a.ts",
        mapOf([
          ["a.ts", "export const foo = 1;"],
          ["b.ts", "const unrelated = 1;"],
        ]),
        mapOf([["t.tsx", "const x = 1;"]]),
      ),
    ).toBe(false);
  });

  it("true for Fragment in jsx-runtime.ts when a .tsx template uses JSX fragment shorthand", () => {
    expect(
      isUsedInProductionCode(
        "Fragment",
        "src/shared/jsx/jsx-runtime.ts",
        mapOf([
          [
            "src/shared/jsx/jsx-runtime.ts",
            "export const Fragment = () => '';",
          ],
        ]),
        mapOf([["t.tsx", "export const View = () => <>hi</>;"]]),
      ),
    ).toBe(true);
  });

  it("false for Fragment when no .tsx template uses JSX fragment shorthand", () => {
    expect(
      isUsedInProductionCode(
        "Fragment",
        "src/shared/jsx/jsx-runtime.ts",
        mapOf([
          [
            "src/shared/jsx/jsx-runtime.ts",
            "export const Fragment = () => '';",
          ],
        ]),
        mapOf([
          ["t.tsx", 'export const View = () => <p>{"<>"}</p>;'],
          ["c.tsx", "// <> in a comment\nexport const X = () => <p />;"],
        ]),
      ),
    ).toBe(false);
  });

  it("false for Fragment exported outside jsx-runtime.ts", () => {
    expect(
      isUsedInProductionCode(
        "Fragment",
        "src/features/other.ts",
        mapOf([["src/features/other.ts", "export const Fragment = () => '';"]]),
        mapOf([["t.tsx", "export const View = () => <>hi</>;"]]),
      ),
    ).toBe(false);
  });

  it("does not credit unrelated exports for JSX fragment shorthand", () => {
    expect(
      isUsedInProductionCode(
        "Other",
        "src/shared/jsx/jsx-runtime.ts",
        mapOf([["src/shared/jsx/jsx-runtime.ts", "export const Other = 1;"]]),
        mapOf([["t.tsx", "export const View = () => <>hi</>;"]]),
      ),
    ).toBe(false);
  });
});

describe("isUsedInTests", () => {
  it("true when a test file imports the symbol", () => {
    expect(
      isUsedInTests(
        "foo",
        mapOf([["x.test.ts", 'import { foo } from "../a.ts";']]),
      ),
    ).toBe(true);
  });

  it("false when no test imports the symbol", () => {
    expect(isUsedInTests("foo", mapOf([["x.test.ts", "const y = 1;"]]))).toBe(
      false,
    );
  });
});

describe("isPrimarilyReExportModule", () => {
  it("false when there are no re-exports", () => {
    expect(isPrimarilyReExportModule("export const x = 1;")).toBe(false);
  });

  it("true when re-exports dominate", () => {
    const content = 'export { a } from "./a.ts";\nexport { b } from "./b.ts";';
    expect(isPrimarilyReExportModule(content)).toBe(true);
  });

  it("false when direct exports tie the re-export count", () => {
    const content = 'export { a } from "./a.ts";\nexport const b = 1;';
    expect(isPrimarilyReExportModule(content)).toBe(false);
  });
});

describe("findTestOnlyExportViolations", () => {
  const src = (content: string): Map<string, string> =>
    mapOf([["a.ts", content]]);

  it("flags an export used only by tests", () => {
    expect(
      findTestOnlyExportViolations(
        "a.ts",
        "shared/a.ts",
        src("export const helper = 1;"),
        mapOf([]),
        mapOf([["x.test.ts", 'import { helper } from "../a.ts";']]),
        [],
      ),
    ).toEqual(['shared/a.ts: "helper" is exported but only used in tests']);
  });

  it("does not flag an export also used in production", () => {
    expect(
      findTestOnlyExportViolations(
        "a.ts",
        "shared/a.ts",
        mapOf([
          ["a.ts", "export const helper = 1;"],
          ["b.ts", 'import { helper } from "./a.ts";\nhelper();'],
        ]),
        mapOf([]),
        mapOf([["x.test.ts", 'import { helper } from "../a.ts";']]),
        [],
      ),
    ).toEqual([]);
  });

  it("does not flag an export used nowhere", () => {
    expect(
      findTestOnlyExportViolations(
        "a.ts",
        "shared/a.ts",
        src("export const helper = 1;"),
        mapOf([]),
        mapOf([["x.test.ts", "const y = 1;"]]),
        [],
      ),
    ).toEqual([]);
  });

  it("respects the allowed-test-hooks list", () => {
    expect(
      findTestOnlyExportViolations(
        "a.ts",
        "shared/a.ts",
        src("export const setFooForTest = 1;"),
        mapOf([]),
        mapOf([["x.test.ts", 'import { setFooForTest } from "../a.ts";']]),
        ["shared/a.ts:setFooForTest"],
      ),
    ).toEqual([]);
  });

  it("returns nothing for a re-export aggregation module", () => {
    expect(
      findTestOnlyExportViolations(
        "a.ts",
        "shared/a.ts",
        src('export { x } from "./x.ts";\nexport { z } from "./z.ts";'),
        mapOf([]),
        mapOf([["x.test.ts", 'import { x } from "../a.ts";']]),
        [],
      ),
    ).toEqual([]);
  });
});
