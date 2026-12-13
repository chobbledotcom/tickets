import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { buildMigrationContext } from "#test-utils/migrations.ts";

describe("buildMigrationContext", () => {
  it("fails loudly when a migration calls an unstubbed member", async () => {
    const context = buildMigrationContext();
    await expect(context.applySchemaChanges()).rejects.toThrow(
      "unused migration context member called",
    );
  });

  it("provides no-op verify hooks for additive migrations and requirements", async () => {
    const context = buildMigrationContext();
    const migration = context.additive({
      description: "noop",
      id: "test-1",
      requires: {},
      up: async () => {},
    });
    expect(await migration.verify()).toBe(undefined);
    expect(await context.verifyRequirement({})()).toBe(undefined);
  });
});
