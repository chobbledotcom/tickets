import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const PREVIOUS_RELEASE =
  "Link stock items to multiple listings with quantities.";
const MIGRATION_ID = "2026-12-19_unlinked_servicing_events";

describeWithEnv(
  "db > migrations > unlinked servicing events",
  { db: true },
  () => {
    it("adds attendees.service_date, rebuilds service_costs for NULL listing_id, keeps existing rows, and stays idempotent", async () => {
      // Simulate a pre-migration database: drop service_date and restore the old NOT NULL service_costs table.
      await runWrite(sql`ALTER TABLE attendees DROP COLUMN service_date`);
      await runWrite(sql`DROP TABLE service_costs`);
      await runWrite(
        sql`CREATE TABLE service_costs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          servicing_attendee_id INTEGER NOT NULL,
          listing_id INTEGER NOT NULL,
          transfer_id INTEGER NOT NULL,
          occurred_at TEXT NOT NULL,
          memo TEXT NOT NULL DEFAULT '',
          created TEXT NOT NULL
        )`,
      );
      await runWrite(
        sql`INSERT INTO service_costs (servicing_attendee_id, listing_id, transfer_id, occurred_at, memo, created)
            VALUES (1, 7, 10, '2026-07-01T00:00:00.000Z', 'enc:memo', '2026-07-01T00:00:00.000Z')`,
      );

      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);
      // Re-running is idempotent.
      await runUpgradeFromRelease(PREVIOUS_RELEASE, MIGRATION_ID);

      // Existing listing-linked row survives the rebuild.
      const existing = await rawDbClient().execute(
        "SELECT servicing_attendee_id, listing_id, transfer_id FROM service_costs WHERE transfer_id = 10",
      );
      expect(existing.rows.length).toBe(1);
      expect(Number(existing.rows[0]?.listing_id)).toBe(7);

      // NULL listing_id is now allowed for other business costs.
      await runWrite(
        sql`INSERT INTO service_costs (servicing_attendee_id, listing_id, transfer_id, occurred_at, memo, created)
            VALUES (1, NULL, 11, '2026-07-02T00:00:00.000Z', 'enc:memo', '2026-07-02T00:00:00.000Z')`,
      );

      // Non-positive listing_id is rejected by the CHECK constraint.
      await expect(
        runWrite(
          sql`INSERT INTO service_costs (servicing_attendee_id, listing_id, transfer_id, occurred_at, memo, created)
              VALUES (1, 0, 12, '2026-07-02T00:00:00.000Z', 'enc:memo', '2026-07-02T00:00:00.000Z')`,
        ),
      ).rejects.toThrow();
    });
  },
);
