import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findFeatureLayoutIssues } from "#scripts/check-feature-layout/rules.ts";

describe("findFeatureLayoutIssues", () => {
  it("passes folders that use standard entry filenames", () => {
    expect(
      findFeatureLayoutIssues([
        "src/features/holidays/admin-routes.ts",
        "src/features/holidays/api-routes.ts",
        "src/features/holidays/api-schema.ts",
        "src/features/holidays/db.ts",
        "src/features/holidays/templates.tsx",
      ]),
    ).toEqual([]);
  });

  it("flags every retired entry filename", () => {
    const files = [
      "src/features/zeta/records.ts",
      "src/features/alpha/admin-api.ts",
      "src/features/beta/admin-routes.tsx",
      "src/features/gamma/api.ts",
      "src/features/delta/queries.ts",
    ];
    expect(findFeatureLayoutIssues(files)).toEqual([
      {
        file: "src/features/alpha/admin-api.ts",
        fix: "rename to api-routes.ts",
        problem: 'uses retired entry name "admin-api.ts"',
        rule: "retired-name",
      },
      {
        file: "src/features/beta/admin-routes.tsx",
        fix: "rename to admin-routes.ts",
        problem: 'uses retired entry name "admin-routes.tsx"',
        rule: "retired-name",
      },
      {
        file: "src/features/delta/queries.ts",
        fix: "rename to db.ts",
        problem: 'uses retired entry name "queries.ts"',
        rule: "retired-name",
      },
      {
        file: "src/features/gamma/api.ts",
        fix: "rename to api-routes.ts",
        problem: 'uses retired entry name "api.ts"',
        rule: "retired-name",
      },
      {
        file: "src/features/zeta/records.ts",
        fix: "rename to db.ts",
        problem: 'uses retired entry name "records.ts"',
        rule: "retired-name",
      },
    ]);
  });

  it("flags single-surface admin-templates.tsx and allows dual-surface folders", () => {
    expect(
      findFeatureLayoutIssues([
        "src/features/images/admin-templates.tsx",
        "src/features/news/admin-templates.tsx",
        "src/features/news/public-templates.tsx",
      ]),
    ).toEqual([
      {
        file: "src/features/images/admin-templates.tsx",
        fix: "rename to templates.tsx",
        problem: "uses admin-templates.tsx without public-templates.tsx",
        rule: "single-surface-template",
      },
    ]);
  });

  it("skips shared buckets, top-level, nested, and non-feature files", () => {
    expect(
      findFeatureLayoutIssues([
        "src/features/admin/api.ts",
        "src/features/api/api.ts",
        "src/features/app/api.ts",
        "src/features/public/api.ts",
        "src/features/auth.ts",
        "src/features/holidays/sub/api.ts",
        "src/shared/db/queries.ts",
      ]),
    ).toEqual([]);
  });

  it("handles absolute paths containing src/features/", () => {
    expect(
      findFeatureLayoutIssues(["/tmp/work/src/features/demo/api.ts"]),
    ).toEqual([
      {
        file: "/tmp/work/src/features/demo/api.ts",
        fix: "rename to api-routes.ts",
        problem: 'uses retired entry name "api.ts"',
        rule: "retired-name",
      },
    ]);
  });
});
