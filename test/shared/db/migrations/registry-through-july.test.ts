import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { loadMigrations } from "#db/migrations/context.ts";
import { IDS_THROUGH_JULY } from "#db/migrations/registry-through-july.ts";

const migrations = await loadMigrations();

it("holds the opening migrations in run order, each matching its module", () => {
  expect(IDS_THROUGH_JULY).toEqual(
    migrations
      .map((migration) => migration.id)
      .slice(0, IDS_THROUGH_JULY.length),
  );
});
