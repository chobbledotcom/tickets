import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { type AliasIssue, findIssues } from "#scripts/check-aliases/rules.ts";

/** One source that imports byParent, plus whatever the test adds. */
const importing = (extra: string): string =>
  `import { byParent } from "#shared/parents.ts";\n${extra}`;

/** One source that imports TokenEntry, plus whatever the test adds. */
const importingToken = (extra: string): string =>
  `import { TokenEntry } from "#features/tickets/token-utils.ts";\n${extra}`;

const expectFindings = (
  file: string,
  source: string,
  expected: AliasIssue[],
): void => {
  expect(findIssues(file, source)).toEqual(expected);
};

/* jscpd:ignore-start -- static data, not code */
const SINGLE_ISSUE_CASES: readonly [
  name: string,
  file: string,
  source: string,
  expected: AliasIssue,
][] = [
  [
    "flags an exported const whose whole value is one imported name",
    "one.ts",
    importing("export const getChildIds = byParent.getIds;\n"),
    {
      alias: "getChildIds",
      fix: "export byParent.getIds itself, and let callers use it",
      line: 2,
      problem: '"getChildIds" renames the imported byParent.getIds',
      rule: "alias-export",
      target: "byParent.getIds",
    },
  ],
  [
    "flags a renamed export clause of a local import once",
    "token.ts",
    importingToken("export { TokenEntry as CheckinEntry };\n"),
    {
      alias: "CheckinEntry",
      fix: "export TokenEntry itself, and let callers use it",
      line: 2,
      problem: '"CheckinEntry" renames the imported TokenEntry',
      rule: "alias-export",
      target: "TokenEntry",
    },
  ],
  [
    "flags a renamed export clause of a local declaration",
    "local-rename.ts",
    "const handle = () => {};\nexport { handle as handleRenewal };\n",
    {
      alias: "handleRenewal",
      fix: "export handle itself, and let callers use it",
      line: 2,
      problem: '"handleRenewal" renames handle',
      rule: "alias-export",
      target: "handle",
    },
  ],
  [
    "flags an exported type alias of an imported type once",
    "token.ts",
    importingToken("export type CheckinEntry = TokenEntry;\n"),
    {
      alias: "CheckinEntry",
      fix: "export TokenEntry itself, and let callers use it",
      line: 2,
      problem: '"CheckinEntry" renames the imported TokenEntry',
      rule: "alias-export",
      target: "TokenEntry",
    },
  ],
  [
    "flags a re-export that renames the foreign name",
    "seventeen.ts",
    'export { TokenEntry as CheckinEntry } from "#features/tickets/token-utils.ts";\n',
    {
      alias: "CheckinEntry",
      fix: "let callers import TokenEntry from its own module, and drop the second name",
      line: 1,
      problem: '"CheckinEntry" renames the imported TokenEntry',
      rule: "alias-export",
      target: "TokenEntry",
    },
  ],
  [
    "flags a rename spelled as a string",
    "eight.ts",
    importingToken('export { TokenEntry as "checkin-entry" };\n'),
    {
      alias: "checkin-entry",
      fix: "export TokenEntry itself, and let callers use it",
      line: 2,
      problem: '"checkin-entry" renames the imported TokenEntry',
      rule: "alias-export",
      target: "TokenEntry",
    },
  ],
  [
    "flags a computed member reached through an import, by its own text",
    "nine.ts",
    importing("export const getChildIds = byParent[choice];\n"),
    {
      alias: "getChildIds",
      fix: "export byParent[choice] itself, and let callers use it",
      line: 2,
      problem: '"getChildIds" renames the imported byParent[choice]',
      rule: "alias-export",
      target: "byParent[choice]",
    },
  ],
  [
    "flags a local destructured member exported by name",
    "fifteen.ts",
    importing("const { getIds } = byParent;\nexport { getIds };\n"),
    {
      alias: "getIds",
      fix: "export byParent.getIds itself, and let callers use it",
      line: 3,
      problem: '"getIds" renames the imported byParent.getIds',
      rule: "alias-export",
      target: "byParent.getIds",
    },
  ],
  [
    "flags an exported const alias of an import once",
    "direct-const.ts",
    'import { t } from "#i18n";\nexport const translate = t;\n',
    {
      alias: "translate",
      fix: "export t itself, and let callers use it",
      line: 2,
      problem: '"translate" renames the imported t',
      rule: "alias-export",
      target: "t",
    },
  ],
  [
    "flags a local const alias exported under a second name",
    "thirteen.ts",
    importing(
      "const getChildIds = byParent.getIds;\nexport { getChildIds as Kids };\n",
    ),
    {
      alias: "Kids",
      fix: "export byParent.getIds itself, and let callers use it",
      line: 3,
      problem: '"Kids" renames the imported byParent.getIds',
      rule: "alias-export",
      target: "byParent.getIds",
    },
  ],
  [
    "flags an annotated alias that only repeats the imported type",
    "fourteen.ts",
    importing(
      "export const getChildIds: typeof byParent.getIds = byParent.getIds;\n",
    ),
    {
      alias: "getChildIds",
      fix: "export byParent.getIds itself, and let callers use it",
      line: 2,
      problem: '"getChildIds" renames the imported byParent.getIds',
      rule: "alias-export",
      target: "byParent.getIds",
    },
  ],
  [
    "flags a renamed named import",
    "import-alias.ts",
    'import { settingsRead as settings } from "#db/settings/read.ts";\n',
    {
      alias: "settings",
      fix: "import settingsRead by its own name, or use a namespace import",
      line: 1,
      problem: '"settings" renames the imported settingsRead',
      rule: "alias-import",
      target: "settingsRead",
    },
  ],
  [
    "flags a plain alias of another type",
    "type-alias.ts",
    "interface Source { id: number }\nexport type Copy = Source;\n",
    {
      alias: "Copy",
      fix: "use Source directly, or define a distinct type",
      line: 2,
      problem: '"Copy" aliases Source',
      rule: "type-alias",
      target: "Source",
    },
  ],
  [
    "flags a plain alias of a primitive keyword",
    "primitive-alias.ts",
    "export type MinorUnits = number;\n",
    {
      alias: "MinorUnits",
      fix: "use number directly, or define a branded type",
      line: 1,
      problem: '"MinorUnits" aliases number',
      rule: "type-alias",
      target: "number",
    },
  ],
];

const CLEAN_CASES: readonly [name: string, file: string, source: string][] = [
  [
    "allows direct, default, and namespace imports",
    "clean-imports.ts",
    'import def from "./a.ts";\n' +
      'import * as ns from "./b.ts";\n' +
      'import { same } from "./c.ts";\n' +
      "export const use = () => [def, ns, same];\n",
  ],
  [
    "allows branded types, unions, objects, and generic specialisations",
    "valid-types.ts",
    "declare const BRAND: unique symbol;\n" +
      'export type MinorUnits = number & { readonly [BRAND]: "MinorUnits" };\n' +
      'export type Status = "open" | "closed";\n' +
      "export type Row = { id: number };\n" +
      'export type PartialRow = Omit<Row, "id">;\n' +
      "export type Box<T> = T;\n",
  ],
  [
    "allows a declared type contract and non-identifier initialisers",
    "valid-consts.ts",
    'import system from "./en/system.json" with { type: "json" };\n' +
      "export const SYSTEM_MESSAGES: Messages = system;\n" +
      "const local = { one: 1 };\n" +
      "export const named = local.one;\n" +
      "export let mutable = local;\n" +
      "export declare const ambient: string;\n",
  ],
  [
    "lets an exported type of its own shape stand",
    "token.ts",
    importingToken("export type Local = { a: number };\n"),
  ],
  [
    "lets an exported type that specialises an import stand",
    "token.ts",
    importingToken("export type Sized = Array<TokenEntry>;\n"),
  ],
  [
    "lets an exported function stand",
    "token.ts",
    importingToken("export function helper(): void {}\n"),
  ],
  [
    "lets an unrenamed re-export publish its name",
    "token.ts",
    'export { TokenEntry } from "#features/tickets/token-utils.ts";\n',
  ],
  [
    "lets a wrapper that adds something stand",
    "four.ts",
    importing(
      "export const ok = makeOutcome(true);\n" +
        "export const ids = byParent.getIds();\n" +
        "function makeOutcome(value: boolean) {\n  return { value };\n}\n",
    ),
  ],
  [
    "lets an unrenamed local export stand",
    "six.ts",
    'import { compact } from "#fp";\nexport { compact };\n',
  ],
  [
    "lets destructuring with computed, default, or rest stand",
    "thirteen.ts",
    importing(
      "const { [name]: computed, withDefault = 3, ...rest } = byParent;\n",
    ),
  ],
  [
    "lets a destructuring from a local value stand",
    "fourteen.ts",
    "const local = { a: 1 };\nconst { a } = local;\nexport { a };\n",
  ],
  [
    "lets a reassigned let stand",
    "sixteen.ts",
    importing(
      "let getChildIds = byParent.getIds;\n" +
        "getChildIds = other;\n" +
        "export { getChildIds };\n",
    ),
  ],
  [
    "allows JSX runtime protocol exports in jsx-runtime.ts",
    "src/shared/jsx/jsx-runtime.ts",
    "const jsx = () => '';\nexport { jsx as jsxDEV, jsx as jsxs };\n",
  ],
  [
    "skips compiler fixtures under test/scripts/unread-fields/fixture/",
    "test/scripts/unread-fields/fixture/shapes/declared.ts",
    "export type Renamed = NamedDirectly;\nexport { A as B };\n",
  ],
];
/* jscpd:ignore-end */

describe("check-aliases rules", () => {
  for (const [name, file, source, expected] of SINGLE_ISSUE_CASES) {
    it(name, () => expectFindings(file, source, [expected]));
  }

  for (const [name, file, source] of CLEAN_CASES) {
    it(name, () => expectFindings(file, source, []));
  }

  it("rejects JSX runtime export names outside jsx-runtime.ts", () => {
    const [issue] = findIssues(
      "src/shared/jsx/other.ts",
      "const jsx = () => '';\nexport { jsx as jsxDEV };\n",
    );
    expect(issue?.rule).toBe("alias-export");
    assertStringIncludes(issue?.problem ?? "", "jsxDEV");
  });

  it("flags an export of a name the import itself renamed", () => {
    const issues = findIssues(
      "token.ts",
      'import { TokenEntry as CheckinEntry } from "#features/tickets/token-utils.ts";\n' +
        "export { CheckinEntry };\n",
    );
    expect(
      issues.map(({ alias, rule, target }) => ({ alias, rule, target })),
    ).toEqual([
      { alias: "CheckinEntry", rule: "alias-import", target: "TokenEntry" },
      { alias: "CheckinEntry", rule: "alias-export", target: "TokenEntry" },
    ]);
  });

  it("flags a local type alias exported by name", () => {
    const issues = findIssues(
      "token.ts",
      importingToken(
        "type CheckinEntry = TokenEntry;\nexport { CheckinEntry };\n",
      ),
    );
    expect(issues.map(({ rule, target }) => ({ rule, target }))).toEqual([
      { rule: "type-alias", target: "TokenEntry" },
      { rule: "alias-export", target: "TokenEntry" },
    ]);
  });

  it("flags members pulled from an import by object or array destructuring", () => {
    const objectIssues = findIssues(
      "eleven.ts",
      importing("export const { getIds, both } = byParent;\n"),
    );
    expect(objectIssues.map(({ alias, target }) => [alias, target])).toEqual([
      ["getIds", "byParent.getIds"],
      ["both", "byParent.both"],
    ]);
    const arrayIssues = findIssues(
      "twelve.ts",
      importing("export const [first, , third] = byParent;\n"),
    );
    expect(arrayIssues.map(({ alias, target }) => [alias, target])).toEqual([
      ["first", "byParent[0]"],
      ["third", "byParent[2]"],
    ]);
  });

  it("flags untyped and typeof-annotated top-level const aliases", () => {
    const issues = findIssues(
      "const-alias.ts",
      "const base = { a: 1 };\nconst copy = base;\nconst typedCopy: typeof base = base;\n",
    );
    expect(
      issues.map(({ alias, line, rule, target }) => ({
        alias,
        line,
        rule,
        target,
      })),
    ).toEqual([
      { alias: "copy", line: 2, rule: "const-alias", target: "base" },
      { alias: "typedCopy", line: 3, rule: "const-alias", target: "base" },
    ]);
  });
});
