/**
 * Fast checks on the metadata that every registered migration declares.
 */
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MIGRATIONS } from "#test/integration/db/migration-restore/helpers.ts";

type Requirement = NonNullable<(typeof MIGRATIONS)[number]["requires"]>;

const declaredRequirementNames = (req: Requirement): string[] => [
  ...(req.newTables ?? []),
  ...(req.indexes ?? []),
  ...(req.triggers ?? []),
  ...(req.absentTables ?? []),
  ...Object.entries(req.columns ?? {}).flatMap(([table, cols]) => [
    table,
    ...cols,
  ]),
];

describe("db > migration metadata", () => {
  it("declares a non-empty unique id, description, and required object names for every migration", () => {
    const ids = MIGRATIONS.map((migration) => migration.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const migration of MIGRATIONS) {
      expect(migration.id.trim().length, migration.id).toBeGreaterThan(0);
      expect(
        migration.description.trim().length,
        `${migration.id} description`,
      ).toBeGreaterThan(0);
      if (!migration.requires) continue;
      for (const name of declaredRequirementNames(migration.requires)) {
        expect(name.trim().length, `${migration.id} requires`).toBeGreaterThan(
          0,
        );
      }
    }
  });
});
