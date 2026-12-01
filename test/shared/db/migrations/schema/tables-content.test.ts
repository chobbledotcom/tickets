import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { contentTables } from "#db/migrations/schema/tables-content.ts";
import {
  expectSchemaDeclarationExact,
  schemaTableNamed,
} from "#test-utils/db/schema-declaration.ts";
import { sqlText } from "#test-utils/sql-text.ts";

test("keeps the complete content schema declaration exact", async () => {
  await expectSchemaDeclarationExact(
    contentTables,
    "4cd43e5ae74662a2b0116d0a9e265ef64393fd578e345c68656ecb2246cfdecf",
  );
});

test("declares the refund-order link on every transfer and indexes it", () => {
  const transfers = schemaTableNamed(contentTables, "transfers");
  expect(sqlText(transfers.columns)).toContainEqual([
    "reverses_group",
    "TEXT NOT NULL DEFAULT ''",
  ]);
  expect(sqlText(transfers.indexes)).toContainEqual({
    columns: ["reverses_group"],
    name: "idx_transfers_reverses_group",
  });
});

test("links a review to a record without an order column", () => {
  const uses = schemaTableNamed(contentTables, "review_uses");
  expect(sqlText(uses.columns)).toEqual([
    ["review_id", "INTEGER NOT NULL"],
    ["item_type", "TEXT NOT NULL"],
    ["item_id", "INTEGER NOT NULL"],
  ]);
  expect(sqlText(uses.indexes)).toContainEqual({
    columns: ["review_id", "item_type", "item_id"],
    name: "idx_review_uses_unique",
    unique: true,
  });
  expect(sqlText(uses.indexes)).toContainEqual({
    columns: ["item_type", "item_id"],
    name: "idx_review_uses_item",
  });
});
