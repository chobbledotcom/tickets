import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  acceptanceTestsOf,
  buildMutationTestMap,
  directTestMapFor,
  requireDirectMutationTests,
  selectMutationTests,
} from "#scripts/mutation/test-map.ts";
import { projectRoot } from "#scripts/project-root.ts";

describe("mutation test map", () => {
  it("selects all direct tests and only changed integration tests", () => {
    expect(
      selectMutationTests(
        ["src/shared/a.ts"],
        [
          "test/shared/a.test.ts",
          "test/shared/a/extra.test.ts",
          "test/shared/b.test.ts",
          "test/integration/unchanged.test.ts",
        ],
        [
          "test/scripts/tool.test.ts",
          "test/shared/b.test.ts",
          "test/integration/changed.test.ts",
        ],
      ),
    ).toEqual([
      "test/shared/a.test.ts",
      "test/shared/a/extra.test.ts",
      "test/integration/changed.test.ts",
    ]);
  });

  it("does not use another source's mirrored tests as fallback tests", () => {
    expect(
      buildMutationTestMap(
        ["src/shared/a.ts", "src/shared/b.tsx"],
        [
          "test/shared/a.test.ts",
          "test/shared/b/first.test.ts",
          "test/shared/b/second.test.tsx",
        ],
      ),
    ).toEqual({
      integrationTestFiles: [],
      specTestFiles: [],
      targets: [
        {
          directTestFiles: ["test/shared/a.test.ts"],
          sourceFile: "src/shared/a.ts",
        },
        {
          directTestFiles: [
            "test/shared/b/first.test.ts",
            "test/shared/b/second.test.tsx",
          ],
          sourceFile: "src/shared/b.tsx",
        },
      ],
    });
  });

  it("mirrors a tooling source to its test/ path", () => {
    expect(
      buildMutationTestMap(
        ["scripts/test-subjects.ts"],
        ["test/scripts/test-subjects.test.ts"],
      ),
    ).toEqual({
      integrationTestFiles: [],
      specTestFiles: [],
      targets: [
        {
          directTestFiles: ["test/scripts/test-subjects.test.ts"],
          sourceFile: "scripts/test-subjects.ts",
        },
      ],
    });
  });

  it("keeps explicit integration tests for the later stage", () => {
    const result = buildMutationTestMap(
      ["src/shared/a.ts"],
      ["test/shared/a.test.ts", "test/integration/app.test.ts"],
    );
    expect(result.integrationTestFiles).toEqual([
      "test/integration/app.test.ts",
    ]);
  });

  it("keeps a mirrored integration path in the integration stage", () => {
    expect(
      buildMutationTestMap(
        ["src/integration/app.ts"],
        ["test/integration/app.test.ts"],
      ),
    ).toEqual({
      integrationTestFiles: ["test/integration/app.test.ts"],
      specTestFiles: [],
      targets: [{ directTestFiles: [], sourceFile: "src/integration/app.ts" }],
    });
  });

  it("gives a child test to the child source", () => {
    const result = buildMutationTestMap(
      ["src/db/attendees.ts", "src/db/attendees/kind.ts"],
      ["test/db/attendees/kind.test.ts"],
    );
    expect(result.targets).toEqual([
      { directTestFiles: [], sourceFile: "src/db/attendees.ts" },
      {
        directTestFiles: ["test/db/attendees/kind.test.ts"],
        sourceFile: "src/db/attendees/kind.ts",
      },
    ]);
  });

  it("removes duplicate paths", () => {
    const result = buildMutationTestMap(
      ["src/ui/scanner.ts", "src/ui/scanner.ts"],
      ["test/ui/scanner.test.ts", "test/ui/scanner.test.ts"],
    );
    expect(result.targets).toEqual([
      {
        directTestFiles: ["test/ui/scanner.test.ts"],
        sourceFile: "src/ui/scanner.ts",
      },
    ]);
  });

  it("rejects a similarly named sibling instead of treating it as integration", () => {
    expect(() =>
      buildMutationTestMap(
        ["src/db/attendees.ts"],
        ["test/db/attendees-notes.test.ts"],
      ),
    ).toThrow("Mutation tests must mirror a selected source");
  });

  it("maps absolute paths inside the project", () => {
    const result = buildMutationTestMap(
      [`${projectRoot}/src/shared/a.ts`],
      [`${projectRoot}/test/shared/a.test.ts`],
    );
    expect(result.targets[0]?.directTestFiles).toEqual([
      `${projectRoot}/test/shared/a.test.ts`,
    ]);
  });

  it("maps paths with mixed Windows and Unix separators", () => {
    const result = buildMutationTestMap(
      ["src\\shared/a.ts"],
      ["test/shared\\a.test.ts", "test\\integration/app.test.ts"],
    );
    expect(result).toEqual({
      integrationTestFiles: ["test\\integration/app.test.ts"],
      specTestFiles: [],
      targets: [
        {
          directTestFiles: ["test/shared\\a.test.ts"],
          sourceFile: "src\\shared/a.ts",
        },
      ],
    });
  });

  it("rejects misplaced legacy tests with every offending path", () => {
    expect(() =>
      buildMutationTestMap(
        ["src/shared/a.ts"],
        ["test/lib/a.test.ts", "test/shared/other.test.ts"],
      ),
    ).toThrow("test/lib/a.test.ts\ntest/shared/other.test.ts");
  });

  it("keeps explicit end-to-end tests in the integration stage", () => {
    const result = buildMutationTestMap(
      ["src/shared/a.ts"],
      ["test/shared/a.test.ts", "test/e2e/booking.test.ts"],
    );
    expect(result.integrationTestFiles).toEqual(["test/e2e/booking.test.ts"]);
  });

  it("puts Cucumber Features in the spec stage", () => {
    expect(
      selectMutationTests(
        ["src/shared/a.ts"],
        ["test/shared/a.test.ts"],
        ["specs/payments/a.feature"],
      ),
    ).toEqual(["test/shared/a.test.ts", "specs/payments/a.feature"]);
    const mapped = buildMutationTestMap(
      ["src/shared/a.ts"],
      ["test/shared/a.test.ts", "specs/payments/a.feature"],
    );
    expect(mapped.integrationTestFiles).toEqual([]);
    expect(mapped.specTestFiles).toEqual(["specs/payments/a.feature"]);
    expect(acceptanceTestsOf(mapped)).toEqual(["specs/payments/a.feature"]);
  });

  it("selects every Cucumber Feature as a fallback, ignoring non-Feature files under specs/", () => {
    expect(
      selectMutationTests(
        ["src/shared/a.ts"],
        [
          "test/shared/a.test.ts",
          "specs/payments/a.feature",
          "specs/payments/b.feature",
          "specs/owners.json",
          "docs/tour.feature",
        ],
        [],
      ),
    ).toEqual([
      "test/shared/a.test.ts",
      "specs/payments/a.feature",
      "specs/payments/b.feature",
    ]);
  });

  it("rejects a non-Feature file under specs/ in the strict map", () => {
    expect(() =>
      buildMutationTestMap(
        ["src/shared/a.ts"],
        ["test/shared/a.test.ts", "specs/owners.json"],
      ),
    ).toThrow("Mutation tests must mirror a selected source");
  });

  it("requires mutable sources to have a mirror-located direct test", () => {
    expect(() =>
      requireDirectMutationTests("src/shared/a.ts", 1, [], []),
    ).toThrow(
      "No direct test mirrors src/shared/a.ts. " +
        "Move its test to the matching path under test/, or cover it in test/blackbox/ or specs/.",
    );
  });

  it("accepts a single direct test file", () => {
    expect(
      requireDirectMutationTests(
        "src/shared/a.ts",
        3,
        ["test/shared/a.test.ts"],
        [],
      ),
    ).toBe(undefined);
  });

  it("allows sources without operators to omit a direct test", () => {
    expect(requireDirectMutationTests("src/shared/types.ts", 0, [], [])).toBe(
      undefined,
    );
  });

  it("selects every black-box test, and no driver or helper file", () => {
    expect(
      selectMutationTests(
        ["src/shared/a.ts"],
        [
          "test/shared/a.test.ts",
          "test/blackbox/logout.test.ts",
          "test/blackbox/driver.ts",
          "test/blackbox/nested/flow.test.tsx",
        ],
        [],
      ),
    ).toEqual([
      "test/shared/a.test.ts",
      "test/blackbox/logout.test.ts",
      "test/blackbox/nested/flow.test.tsx",
    ]);
  });

  it("runs black-box tests in the integration stage, after the direct tests", () => {
    const map = buildMutationTestMap(
      ["src/shared/a.ts"],
      ["test/shared/a.test.ts", "test/blackbox/logout.test.ts"],
    );
    expect(map.targets[0]?.directTestFiles).toEqual(["test/shared/a.test.ts"]);
    expect(map.integrationTestFiles).toEqual(["test/blackbox/logout.test.ts"]);
    expect(acceptanceTestsOf(map)).toEqual(["test/blackbox/logout.test.ts"]);
  });

  it("leaves the other integration tests out of the acceptance list", () => {
    const map = buildMutationTestMap(
      ["src/shared/a.ts"],
      ["test/shared/a.test.ts", "test/integration/flow.test.ts"],
    );
    expect(acceptanceTestsOf(map)).toEqual([]);
  });

  it("lets a source stand on black-box tests or Cucumber Features alone", () => {
    expect(
      requireDirectMutationTests(
        "src/shared/a.ts",
        3,
        [],
        ["test/blackbox/logout.test.ts"],
      ),
    ).toBe(undefined);
    expect(
      requireDirectMutationTests(
        "src/shared/a.ts",
        3,
        [],
        ["specs/payments/a.feature"],
      ),
    ).toBe(undefined);
  });

  it("leaves an unrelated test file out of the strict map", () => {
    const map = directTestMapFor(
      ["src/shared/a.ts"],
      ["test/shared/a.test.ts", "test/serve-app.test.ts"],
    );

    expect(map.get("src/shared/a.ts")).toEqual(["test/shared/a.test.ts"]);
  });

  it("selects the migration-restore tests when a migration source changes", () => {
    expect(
      selectMutationTests(
        ["src/shared/db/migrations/2026-07-19_maintenance_checkpoint.ts"],
        [
          "test/integration/db/migration-restore/chain.test.ts",
          "test/integration/db/migration-restore/helpers.ts",
          "test/integration/db/migration-restore/restore-a.test.ts",
          "test/integration/unchanged.test.ts",
        ],
        [],
      ),
    ).toEqual([
      "test/integration/db/migration-restore/chain.test.ts",
      "test/integration/db/migration-restore/restore-a.test.ts",
    ]);
  });

  it("leaves the migration-restore tests out when no migration source changes", () => {
    expect(
      selectMutationTests(
        ["src/shared/a.ts"],
        [
          "test/shared/a.test.ts",
          "test/integration/db/migration-restore/chain.test.ts",
        ],
        [],
      ),
    ).toEqual(["test/shared/a.test.ts"]);
  });

  it("pairs migration sources with the migration-restore suite as direct tests", () => {
    const result = buildMutationTestMap(
      [
        "src/shared/db/migrations/2026-07-19_maintenance_checkpoint.ts",
        "src/shared/a.ts",
      ],
      [
        "test/shared/a.test.ts",
        "test/integration/db/migration-restore/metadata.test.ts",
        "test/integration/db/migration-restore/chain.test.ts",
        "test/blackbox/logout.test.ts",
      ],
    );
    expect(result).toEqual({
      integrationTestFiles: ["test/blackbox/logout.test.ts"],
      specTestFiles: [],
      targets: [
        {
          directTestFiles: [
            "test/integration/db/migration-restore/metadata.test.ts",
            "test/integration/db/migration-restore/chain.test.ts",
          ],
          sourceFile:
            "src/shared/db/migrations/2026-07-19_maintenance_checkpoint.ts",
        },
        {
          directTestFiles: ["test/shared/a.test.ts"],
          sourceFile: "src/shared/a.ts",
        },
      ],
    });
  });

  it("keeps migration-restore tests in the integration stage when no migration source is targeted", () => {
    const result = buildMutationTestMap(
      ["src/shared/a.ts"],
      [
        "test/shared/a.test.ts",
        "test/integration/db/migration-restore/chain.test.ts",
      ],
    );
    expect(result).toEqual({
      integrationTestFiles: [
        "test/integration/db/migration-restore/chain.test.ts",
      ],
      specTestFiles: [],
      targets: [
        {
          directTestFiles: ["test/shared/a.test.ts"],
          sourceFile: "src/shared/a.ts",
        },
      ],
    });
  });
});
