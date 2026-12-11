import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { loadMigrations } from "#db/migrations/context.ts";
import { RECENT_IDS } from "#db/migrations/registry-recent.ts";

const migrations = await loadMigrations();

it("holds the recent migrations in run order, each matching its module", () => {
  expect(RECENT_IDS).toEqual(
    migrations.map((migration) => migration.id).slice(-RECENT_IDS.length),
  );
});
