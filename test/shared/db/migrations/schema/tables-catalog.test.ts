import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { catalogTables } from "#db/migrations/schema/tables-catalog.ts";
import {
  expectSchemaDeclarationExact,
  schemaTableNamed,
} from "#test-utils/db/schema-declaration.ts";
import { sqlText } from "#test-utils/sql-text.ts";

it("keeps the complete catalog schema exact", async () => {
  await expectSchemaDeclarationExact(
    catalogTables,
    "4964297683ca601410344f7e452d7c66ebbcf435af7f4264b10b09e42a806b7f",
  );
});

it("keeps a group's stored door and visibility defaults", () => {
  const columns = sqlText(schemaTableNamed(catalogTables, "groups").columns);
  for (const column of [
    ["show_hidden_listings", "INTEGER NOT NULL DEFAULT 1"],
    // The door default keeps one listing admitted per scan until a group
    // ticks its checkbox.
    ["scan_checks_in_all_listings", "INTEGER NOT NULL DEFAULT 0"],
  ]) {
    expect(columns).toContainEqual(column);
  }
});
