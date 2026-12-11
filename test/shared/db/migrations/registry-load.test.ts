import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MIGRATION_IDS } from "#db/migrations/registry.ts";

it("registers every dated migration module exactly once", async () => {
  const directory = new URL(
    "../../../../src/shared/db/migrations/",
    import.meta.url,
  );
  const entries = await Array.fromAsync(Deno.readDir(directory));
  const modules = entries
    .filter((entry) => entry.isFile && /^\d{4}-.*\.ts$/.test(entry.name))
    .map((entry) => entry.name.slice(0, -3));
  expect(MIGRATION_IDS.toSorted()).toEqual(modules.toSorted());
});
