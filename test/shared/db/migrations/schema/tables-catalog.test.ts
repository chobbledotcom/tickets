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
    "17bbe712a0f7699bc8bcfba453fc1c945e54b499a890df41cba59167bfa9f6fc",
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
