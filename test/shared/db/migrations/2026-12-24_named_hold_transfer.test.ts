import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { indexExists, runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE =
  "Add date-aware stock allocations for customer bookings.";
const MIGRATION_ID = "2026-12-24_named_hold_transfer";

const downgradeHolds = async (): Promise<void> => {
  await runWrite(sql`DROP INDEX IF EXISTS idx_stock_holds_allocation`);
  await runWrite(sql`
    CREATE TABLE stock_holds_old (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stock_item_id INTEGER NOT NULL,
      item_revision INTEGER NOT NULL,
      held_for TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity >= 1),
      first_day TEXT NOT NULL,
      last_day TEXT NOT NULL CHECK (last_day >= first_day),
      revision INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('open', 'released'))
    )
  `);
  await runWrite(sql`
    INSERT INTO stock_holds_old (id, stock_item_id, item_revision, held_for, quantity, first_day, last_day, revision, idempotency_key, outcome)
    SELECT id, stock_item_id, item_revision, held_for, quantity, first_day, last_day, revision, idempotency_key,
           CASE outcome WHEN 'open' THEN 'open' ELSE 'released' END
    FROM stock_holds
  `);
  await runWrite(sql`DROP TABLE stock_holds`);
  await runWrite(sql`ALTER TABLE stock_holds_old RENAME TO stock_holds`);
  await runWrite(
    sql`CREATE INDEX idx_stock_holds_item_days ON stock_holds(stock_item_id, outcome, last_day, first_day)`,
  );
  await runWrite(
    sql`CREATE INDEX idx_stock_holds_open ON stock_holds(last_day) WHERE outcome = 'open'`,
  );
  await runWrite(
    sql`CREATE UNIQUE INDEX idx_stock_holds_idempotency ON stock_holds(idempotency_key)`,
  );
};

describeWithEnv("db > migrations > named hold transfer", { db: true }, () => {
  it("adds the allocation link and its unique index to stock_holds", async () => {
    const room = await stockRoom();
    const item = await addItem(room.api, itemBody(room, { sku: "HOLD-1" }));
    await downgradeHolds();

    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
    await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

    expect(await indexExists("idx_stock_holds_allocation")).toBe(true);

    const columns = await rawDbClient().execute(
      "PRAGMA table_info(stock_holds)",
    );
    expect(columns.rows.map((row) => String(row.name))).toContain(
      "allocation_id",
    );

    await runWrite(
      sql`INSERT INTO stock_holds (stock_item_id, item_revision, held_for, quantity, first_day, last_day, revision, idempotency_key, outcome, allocation_id)
            VALUES (${item.id}, 1, 'Ada', 1, '2026-12-19', '2026-12-20', 1, 'hold-1', 'released', NULL)`,
    );
    await expect(
      runWrite(
        sql`INSERT INTO stock_holds (stock_item_id, item_revision, held_for, quantity, first_day, last_day, revision, idempotency_key, outcome, allocation_id)
              VALUES (${item.id}, 1, 'Ben', 1, '2026-12-19', '2026-12-20', 1, 'hold-2', 'transferred', NULL)`,
      ),
    ).rejects.toThrow("CHECK constraint failed");
    await runWrite(
      sql`INSERT INTO stock_holds (stock_item_id, item_revision, held_for, quantity, first_day, last_day, revision, idempotency_key, outcome, allocation_id)
            VALUES (${item.id}, 1, 'Cara', 1, '2026-12-19', '2026-12-20', 1, 'hold-3', 'transferred', 7)`,
    );
    await expect(
      runWrite(
        sql`INSERT INTO stock_holds (stock_item_id, item_revision, held_for, quantity, first_day, last_day, revision, idempotency_key, outcome, allocation_id)
              VALUES (${item.id}, 1, 'Dee', 1, '2026-12-19', '2026-12-20', 1, 'hold-4', 'transferred', 7)`,
      ),
    ).rejects.toThrow("UNIQUE constraint failed");
  });
});
