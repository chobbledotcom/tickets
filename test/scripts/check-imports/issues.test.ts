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

  describe("same-folder relative imports", () => {
    const FOLDER_ALIASES = [
      ...ALIASES,
      { name: "#features/", target: "./src/features/" },
      { name: "#payment/", target: "./src/shared/payment/" },
      { name: "#templates/", target: "./src/ui/templates/" },
      { name: "#test/", target: "./test/" },
      { name: "#test-utils/", target: "./test/test-utils/" },
    ];
    const folderMessages = (file: string, source: string) =>
      findImportIssues(file, source, FOLDER_ALIASES).map(
        (issue) => issue.message,
      );

    it("flags a # import targeting a sibling in the same cohesive folder", () => {
      for (const [file, specifier, expected] of [
        [
          "src/features/tickets/index.ts",
          "#features/tickets/token-utils.ts",
          "./token-utils.ts",
        ],
        [
          "src/features/api/payment-processing/a.ts",
          "#features/api/payment-processing/b.ts",
          "./b.ts",
        ],
        ["src/shared/payment/a.ts", "#payment/b.ts", "./b.ts"],
        ["src/shared/db/stock/a.ts", "#db/stock/b.ts", "./b.ts"],
        [
          "src/ui/templates/components/a.tsx",
          "#templates/components/b.tsx",
          "./b.tsx",
        ],
        [
          "test/features/tickets/routes.test.ts",
          "#test/features/tickets/helpers.ts",
          "./helpers.ts",
        ],
        [
          "test/features/api/payment-processing/items/budget.test.ts",
          "#test/features/api/payment-processing/items/helpers.ts",
          "./helpers.ts",
        ],
        [
          "test/blackbox/bookings/a.test.ts",
          "#test/blackbox/bookings/b.ts",
          "./b.ts",
        ],
        ["test/shared/stock/a.test.ts", "#test/shared/stock/b.ts", "./b.ts"],
        ["test/specs/support/a.ts", "#test/specs/support/b.ts", "./b.ts"],
      ] as const) {
        expect(
          folderMessages(file, `import { a } from "${specifier}";\n`),
        ).toEqual([`imports "${specifier}" — write "${expected}" instead`]);
      }
    });

    it("allows cross-folder, flat-bucket, root, and nested imports", () => {
      for (const [file, source] of [
        [
          "src/features/tickets/index.ts",
          'import { a } from "#features/wallet/index.ts";\n',
        ],
        [
          "src/features/admin/a.ts",
          'import { b } from "#features/admin/b.ts";\n',
        ],
        [
          "src/features/a.ts",
          'import { b } from "#features/tickets/index.ts";\n',
        ],
        ["src/shared/a.ts", 'import { b } from "#shared/b.ts";\n'],
        ["src/shared/db/a.ts", 'import { b } from "#db/b.ts";\n'],
        [
          "src/ui/templates/admin/a.tsx",
          'import { b } from "#templates/admin/b.tsx";\n',
        ],
        [
          "src/features/tickets/index.ts",
          'import { b } from "#features/tickets/sub/b.ts";\n',
        ],
        [
          "src/shared/db/attendees/a.ts",
          'import { b } from "#db/attendees/capacity/b.ts";\n',
        ],
        ["src/a.ts", 'import { b } from "#shared/b.ts";\n'],
        [
          "test/features/tickets/routes.test.ts",
          'import { a } from "#test/features/invoices/helpers.ts";\n',
        ],
        [
          "test/features/tickets/routes.test.ts",
          'import { a } from "#test/features/tickets/sub/helpers.ts";\n',
        ],
        [
          "test/features/tickets/routes.test.ts",
          'import { a } from "#test-utils/db.ts";\n',
        ],
        ["test/shared/a.test.ts", 'import { a } from "#test/shared/b.ts";\n'],
        ["test/test-utils/a.ts", 'import { a } from "#test-utils/b.ts";\n'],
        [
          "test/blackbox/a.test.ts",
          'import { a } from "#test/blackbox/b.ts";\n',
        ],
        ["test/a.test.ts", 'import { a } from "#test/b.ts";\n'],
      ] as const) {
        expect(folderMessages(file, source)).toEqual([]);
      }
    });
  });
});
