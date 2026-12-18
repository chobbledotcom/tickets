import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  createBackupZip,
  PostResetError,
  restoreFromSql,
  restoreFromZip,
} from "#db/backup.ts";
import { exportTable, snapshotReader } from "#db/backup-snapshot.ts";
import { getDb, queryAll, queryOne, withReadSnapshot } from "#db/client.ts";
import { verifyCurrentAppSchema } from "#db/migrations/schema-sync.ts";
import { initDb } from "#db/migrations.ts";
import { CONTENT_REVISION_KEY } from "#db/revision-sql.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { unzipSync, zipSync } from "#shared/zip.ts";
import {
  addPool,
  hire,
  linkPoolListing,
  SAT,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { PATH } from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookTestAttendee,
  decryptFirstAttendee,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestAttributeWithOptions } from "#test-utils/db-helpers/attributes.ts";
import {
  createTestListing,
  storedListingNames,
} from "#test-utils/db-helpers/listings.ts";
import { settingsValueOrNull } from "#test-utils/migrations.ts";

/**
 * Regression tests for restoring a backup taken before a column-dropping
 * migration. The restore rebuilds the database at the CURRENT schema and then
 * replays the dump, so an INSERT that still writes a since-dropped column
 * (e.g. listings.image_url, dropped by 2026-07-05_first_class_images) used to
 * fail with "table listings has no column named image_url" — aborting the
 * restore after the wipe. The dump's own schema_migrations rows record the
 * drop migration as pending, so restoring the column lets the next boot
 * replay it exactly as a live upgrade would.
 */
describeWithEnv("db > backup restore", { db: true, triggers: true }, () => {
  const listingCount = async (): Promise<number> =>
    (await queryOne<{ n: number }>(sql`SELECT COUNT(*) AS n FROM listings`))!.n;
  /** Export one table through its own snapshot, as a dump would. */
  const exportInSnapshot = async (table: string): Promise<string> =>
    (
      await withReadSnapshot((snapshot) =>
        exportTable(table, snapshotReader(snapshot)),
      )
    ).sql;
  const zipSql = (file: string, sql: string): Uint8Array =>
    zipSync({ [file]: new TextEncoder().encode(sql) });
  /** Assert the stored totals of a listing that holds one booked ticket. */
  const expectOneBookedTicket = async (listingId: number): Promise<void> => {
    expect(
      await queryOne<{ booked_quantity: number; tickets_count: number }>(
        sql`SELECT booked_quantity, tickets_count FROM listings WHERE id = ${listingId}`,
      ),
    ).toEqual({ booked_quantity: 1, tickets_count: 1 });
  };

  const listingColumnNames = async (): Promise<string[]> => {
    const rows = await queryAll<{ name: string }>(
      sql`SELECT name FROM pragma_table_info('listings')`,
    );
    return rows.map((row) => row.name);
  };

  it("preserves stored listing totals while replaying booking rows", async () => {
    const listing = await createTestListing({ name: "Stored totals" });
    await bookTestAttendee([listing.id]);
    const archived = await settingsValueOrNull(CONTENT_REVISION_KEY);
    expect(archived).toMatch(/\S/);
    const zip = await createBackupZip();

    await restoreFromZip(zip);
    const restored = await settingsValueOrNull(CONTENT_REVISION_KEY);
    expect(restored).toMatch(/\S/);
    expect(restored).not.toBe(archived);

    await expectOneBookedTicket(listing.id);
  });

  it("restores encrypted attendee details with their booking", async () => {
    const listing = await createTestListing({ name: "Attendee details" });
    await bookTestAttendee([listing.id], "Jane Doe", "jane.doe@example.test");

    await restoreFromZip(await createBackupZip());
    await settings.loadKeys([CONFIG_KEYS.WRAPPED_PRIVATE_KEY]);

    expect(await decryptFirstAttendee(listing.id)).toMatchObject({
      email: "jane.doe@example.test",
      name: "Jane Doe",
      quantity: 1,
    });
  });

  it("restores stock pools, pool links, allocations, and sealed move receipts intact", async () => {
    const room = await hire("Bell Tent Hire");
    const b2 = await addLocation(room.api, ["bin", "BR2"]);
    const pool = await addPool(room.api, "Bell Tents");
    expect(
      (await linkPoolListing(room.api, pool.id, room.daily.id, 2)).status,
    ).toBe(201);
    const tent = await room.unit("TENT-BK-1", {
      name: "Tent 1",
      pool_id: pool.id,
    });
    const customer = await room.book("Sam Camper", SAT);
    await room.reserve(customer, tent, 1);
    const moved = await room.api.post(`${PATH}/${tent.id}/move`, {
      idempotency_key: "backup-move-receipt-1",
      location_id: b2.id,
      revision: tent.revision + 1,
    });
    expect(moved.status).toBe(200);
    const zip = await createBackupZip();
    const dump = new TextDecoder().decode(
      unzipSync(zip)["stock_movements.sql"],
    );
    expect(dump).not.toContain("TENT-BK-1");
    expect(dump).not.toContain(b2.path);

    await restoreFromZip(zip);

    expect(
      await Promise.all([
        queryAll(sql`SELECT id FROM stock_pools`),
        queryAll(sql`SELECT id, pool_id FROM stock_items`),
        queryAll(
          sql`SELECT pool_id, quantity_required FROM stock_pool_listings`,
        ),
        queryAll(
          sql`SELECT stock_item_id, quantity, status FROM stock_allocations`,
        ),
      ]),
    ).toEqual([
      [{ id: pool.id }],
      [{ id: tent.id, pool_id: pool.id }],
      [{ pool_id: pool.id, quantity_required: 2 }],
      [{ quantity: 1, status: "reserved", stock_item_id: tent.id }],
    ]);
    const replayed = await room.api.post(`${PATH}/${tent.id}/move`, {
      idempotency_key: "backup-move-receipt-1",
      location_id: b2.id,
      revision: tent.revision + 1,
    });
    expect(replayed.status).toBe(200);
    expect((replayed.body as { receipt: unknown }).receipt).toEqual(
      (moved.body as { receipt: unknown }).receipt,
    );
  });

  it("backs up and restores selections before the attribute link migration", async () => {
    const listing = await createTestListing({ name: "Old listing" });
    const {
      options: [easy, hard],
    } = await createTestAttributeWithOptions("Difficulty", ["Easy", "Hard"]);
    const db = getDb();
    await db.batch(
      [
        sql`ALTER TABLE attributes DROP COLUMN scope`,
        sql`DROP TABLE attribute_option_links`,
        sql`DELETE FROM schema_migrations WHERE id = '2026-12-07_attribute_option_links'`,
        sql`CREATE TABLE listing_attribute_options (listing_id INTEGER NOT NULL, option_id INTEGER NOT NULL, PRIMARY KEY (listing_id, option_id))`,
        sql`INSERT INTO listing_attribute_options (listing_id, option_id)
            VALUES (${listing.id}, ${easy!.id}), (${listing.id}, ${hard!.id})`,
      ],
      "write",
    );
    const zip = await createBackupZip();
    await db.execute(sql`DROP TABLE listing_attribute_options`);

    await restoreFromZip(zip);
    await initDb();

    expect(
      await queryAll(sql`SELECT entity_type, entity_id, option_id
      FROM attribute_option_links ORDER BY option_id`),
    ).toEqual([
      { entity_id: listing.id, entity_type: "listing", option_id: easy!.id },
      { entity_id: listing.id, entity_type: "listing", option_id: hard!.id },
    ]);
    expect(await queryAll(sql`SELECT scope FROM attributes`)).toEqual([
      { scope: "listing" },
    ]);
    expect(
      await queryOne(sql`SELECT name FROM sqlite_master
      WHERE name = 'listing_attribute_options'`),
    ).toBeNull();
  });

  it("rejects malformed legacy link data before wiping the database", async () => {
    await createTestListing({ name: "Must stay" });
    await expect(
      restoreFromSql(
        'INSERT INTO "listing_attribute_options" ("listing_id", "option_id") VALUES (1, NULL);',
      ),
    ).rejects.toThrow("Backup has an invalid listing attribute option insert");
    expect(await storedListingNames()).toEqual(["Must stay"]);
  });

  it("reinstalls listing total triggers after importing rows", async () => {
    const listing = await createTestListing({ name: "Restored triggers" });
    await restoreFromZip(await createBackupZip());

    const attendee = await getDb().execute(
      sql`INSERT INTO attendees (created, pii_blob) VALUES ('2026-07-22T00:00:00.000Z', '')`,
    );
    await getDb().execute(
      sql`INSERT INTO listing_attendees (listing_id, attendee_id) VALUES (${listing.id}, ${Number(
        attendee.lastInsertRowid,
      )})`,
    );

    await expectOneBookedTicket(listing.id);
  });

  it("keeps validation triggers active while importing rows", async () => {
    await expect(
      restoreFromSql("INSERT INTO attendee_answers (attendee_id) VALUES (1);"),
    ).rejects.toThrow("invalid attendee answer");

    expect(
      await queryOne<{ count: number }>(
        sql`SELECT COUNT(*) AS count FROM attendee_answers`,
      ),
    ).toEqual({ count: 0 });
    await verifyCurrentAppSchema();
  });

  it("keeps unique indexes active while importing rows", async () => {
    const listing =
      "INSERT INTO listings (created, max_attendees, slug_index) " +
      "VALUES ('2026-07-22T00:00:00.000Z', 1, 'duplicate');";

    await expect(restoreFromSql(`${listing}\n${listing}`)).rejects.toThrow(
      "UNIQUE constraint failed: listings.slug_index",
    );

    expect(await listingCount()).toBe(0);
    await verifyCurrentAppSchema();
  });

  it("rejects one oversized statement before wiping existing data", async () => {
    await createTestListing({ name: "Still here" });
    const statement = `INSERT INTO "settings" ("key", "value") VALUES ('oversized', '${"x".repeat(
      600_000,
    )}');`;

    await expect(
      restoreFromZip(zipSql("settings.sql", statement)),
    ).rejects.toThrow("Backup SQL statement is larger than 524288 bytes");

    expect(await listingCount()).toBe(1);
  });

  it("rejects a statement for the wrong table before wiping existing data", async () => {
    await createTestListing({ name: "Still here" });
    const statement = 'INSERT INTO "events" ("id") VALUES (1);';

    await expect(
      restoreFromZip(zipSql("settings.sql", statement)),
    ).rejects.toThrow(
      "Backup file settings.sql contains SQL for events instead of settings",
    );

    expect(await listingCount()).toBe(1);
  });

  it("rejects non-insert SQL before wiping existing data", async () => {
    await createTestListing({ name: "Still here" });

    await expect(
      restoreFromZip(zipSql("settings.sql", "DELETE FROM settings;")),
    ).rejects.toThrow(
      "Backup file settings.sql contains a statement that is not an INSERT",
    );

    expect(await listingCount()).toBe(1);
  });

  it("rejects a partial backup without a manifest before wiping existing data", async () => {
    await createTestListing({ name: "From partial backup" });
    const sql = await exportInSnapshot("listings");
    await createTestListing({ name: "Must stay" });

    await expect(restoreFromZip(zipSql("listings.sql", sql))).rejects.toThrow(
      "Backup without a manifest is missing required data for tables: settings, schema_migrations, attendee_statuses",
    );

    expect(await storedListingNames()).toEqual([
      "From partial backup",
      "Must stay",
    ]);
  });

  it("keeps restored data when the final progress callback fails", async () => {
    await createTestListing({ name: "From backup" });
    const zip = await createBackupZip();
    await createTestListing({ name: "Not in backup" });

    const error = await restoreFromZip(zip, ({ stage }) => {
      if (stage === "clearing-caches") throw new Error("progress stopped");
    }).catch((caught: unknown) => caught);

    expect(error).toEqual(new Error("progress stopped"));
    expect(await storedListingNames()).toEqual(["From backup"]);
  });

  describe("backups taken before a column-dropping migration", () => {
    const FIRST_CLASS_IMAGES_ID = "2026-07-05_first_class_images";

    /** Reshape the test database into its pre-first-class-images form: the
     *  legacy encrypted image columns are back on listings and the migration
     *  that drops them is not yet recorded. */
    const downgradeToLegacyImageColumns = async (): Promise<void> => {
      await getDb().execute(
        sql`ALTER TABLE listings ADD COLUMN image_url TEXT NOT NULL DEFAULT ''`,
      );
      await getDb().execute(
        sql`ALTER TABLE listings ADD COLUMN image_thumb_url TEXT NOT NULL DEFAULT ''`,
      );
      await getDb().execute(
        sql`DELETE FROM schema_migrations WHERE id = ${FIRST_CLASS_IMAGES_ID}`,
      );
      await getDb().execute(
        sql`UPDATE settings SET value = 'pre-images' WHERE key = 'db_schema_hash'`,
      );
    };

    it("restores the legacy column and replays the migration on next boot", async () => {
      // Create the listing first: the admin route it posts through runs
      // initDb, which would replay the un-recorded migration and drop the
      // legacy columns again if the downgrade had already happened.
      await createTestListing({ name: "Legacy Image Listing" });
      await downgradeToLegacyImageColumns();
      await getDb().execute(
        sql`UPDATE listings SET image_url = 'legacy-image-cipher'`,
      );
      const zip = await createBackupZip();

      await restoreFromZip(zip);

      // The replayed dump carried the since-dropped column; the restore must
      // re-add it so the data survives for the pending migration to pick up.
      const replayed = await queryOne<{ image_url: string }>(
        sql`SELECT image_url FROM listings`,
      );
      expect(replayed?.image_url).toBe("legacy-image-cipher");

      // The next boot sees the restored (older) markers and replays the
      // pending migration: the image is promoted to a first-class record and
      // the legacy columns are dropped again.
      await initDb();
      const image = await queryOne<{
        filename: string;
        filename_thumb: string;
      }>(sql`SELECT filename, filename_thumb FROM images`);
      expect(image?.filename).toBe("legacy-image-cipher");
      expect(image?.filename_thumb).toBe("legacy-image-cipher");
      const use = await queryOne<{ item_type: string }>(
        sql`SELECT item_type FROM image_uses`,
      );
      expect(use?.item_type).toBe("listing");
      assert(!(await listingColumnNames()).includes("image_url"));
    });
    it("restores pre-scan-token stock rows without colliding on blank scan_token_index and backfills tokens on boot", async () => {
      await getDb().execute(
        sql`DELETE FROM schema_migrations WHERE id = '2026-12-17_stock_scan_tokens'`,
      );
      await getDb().execute(
        sql`UPDATE settings SET value = 'pre-scan-tokens' WHERE key = 'db_schema_hash'`,
      );
      const migrationsSql = await exportInSnapshot("schema_migrations");
      const settingsSql = await exportInSnapshot("settings");
      const legacyDump = [
        migrationsSql,
        settingsSql,
        `INSERT INTO "stock_locations" ("id", "kind", "path", "path_index", "name", "notes", "status", "revision") VALUES (1, 'site', 'WH1', 'idx-wh1', 'Warehouse 1', '', 'active', 1);`,
        `INSERT INTO "stock_locations" ("id", "kind", "path", "path_index", "name", "notes", "status", "revision") VALUES (2, 'site', 'WH2', 'idx-wh2', 'Warehouse 2', '', 'active', 1);`,
        `INSERT INTO "stock_items" ("id", "location_id", "item_kind", "tracking_mode", "sku", "sku_index", "name", "description", "quantity", "status", "revision") VALUES (1, 1, 'primary', 'unit', 'TENT-1', 'idx-tent-1', 'Tent 1', '', 1, 'available', 1);`,
        `INSERT INTO "stock_items" ("id", "location_id", "item_kind", "tracking_mode", "sku", "sku_index", "name", "description", "quantity", "status", "revision") VALUES (2, 2, 'primary', 'unit', 'TENT-2', 'idx-tent-2', 'Tent 2', '', 1, 'available', 1);`,
      ].join("\n");

      await restoreFromSql(legacyDump);
      expect(
        await queryAll<{ scan_token_index: string }>(
          sql`SELECT scan_token_index FROM stock_locations ORDER BY id`,
        ),
      ).toEqual([{ scan_token_index: "" }, { scan_token_index: "" }]);
      expect(
        await queryAll<{ scan_token_index: string }>(
          sql`SELECT scan_token_index FROM stock_items ORDER BY id`,
        ),
      ).toEqual([{ scan_token_index: "" }, { scan_token_index: "" }]);

      await initDb();
      const locTokens = await queryAll<{
        scan_token: string;
        scan_token_index: string;
      }>(
        sql`SELECT scan_token, scan_token_index FROM stock_locations ORDER BY id`,
      );
      const itemTokens = await queryAll<{
        scan_token: string;
        scan_token_index: string;
      }>(sql`SELECT scan_token, scan_token_index FROM stock_items ORDER BY id`);
      const all = [...locTokens, ...itemTokens];
      expect(all).toHaveLength(4);
      for (const row of all) {
        expect(row.scan_token.startsWith("enc:")).toBe(true);
        expect(row.scan_token_index).not.toBe("");
      }
      expect(new Set(all.map((row) => row.scan_token_index)).size).toBe(4);
    });

    it("restores pre-idempotency stock_movements rows with NULL idempotency_key and applies migration cleanly", async () => {
      await getDb().execute(
        sql`DELETE FROM settings WHERE key = ${CONTENT_REVISION_KEY}`,
      );
      await getDb().execute(
        sql`DELETE FROM schema_migrations WHERE id = '2026-12-18_stock_movement_idempotency'`,
      );
      await getDb().execute(
        sql`UPDATE settings SET value = 'pre-movement-idempotency' WHERE key = 'db_schema_hash'`,
      );
      const migrationsSql = await exportInSnapshot("schema_migrations");
      const settingsSql = await exportInSnapshot("settings");
      const legacyDump = [
        migrationsSql,
        settingsSql,
        `INSERT INTO "stock_locations" ("id", "kind", "path", "path_index", "name", "notes", "status", "revision", "scan_token", "scan_token_index") VALUES (1, 'site', 'WH1', 'idx-wh1', 'Warehouse 1', '', 'active', 1, 'enc:l1', 'tok-l1');`,
        `INSERT INTO "stock_items" ("id", "location_id", "item_kind", "tracking_mode", "sku", "sku_index", "name", "description", "quantity", "status", "revision", "scan_token", "scan_token_index") VALUES (1, 1, 'primary', 'unit', 'TENT-1', 'idx-tent-1', 'Tent 1', '', 1, 'available', 1, 'enc:i1', 'tok-i1');`,
        `INSERT INTO "stock_movements" ("id", "created", "stock_item_id", "kind", "to_status", "to_location_id") VALUES (1, '2026-12-17T10:00:00Z', 1, 'receive', 'available', 1);`,
        `INSERT INTO "stock_movements" ("id", "created", "stock_item_id", "kind", "to_status", "to_location_id") VALUES (2, '2026-12-17T10:05:00Z', 1, 'receive', 'available', 1);`,
      ].join("\n");

      await restoreFromSql(legacyDump);
      expect(await settingsValueOrNull(CONTENT_REVISION_KEY)).toMatch(/\S/);
      await initDb();
      expect(
        await queryAll<{
          id: number;
          idempotency_key: string | null;
          receipt_json: string | null;
        }>(
          sql`SELECT id, idempotency_key, receipt_json FROM stock_movements ORDER BY id`,
        ),
      ).toEqual([
        { id: 1, idempotency_key: null, receipt_json: null },
        { id: 2, idempotency_key: null, receipt_json: null },
      ]);
    });
  });

  describe("backups this build cannot replay", () => {
    it("an orphaned marker from a historically renamed migration is not refused", async () => {
      // Real databases carry schema_migrations rows whose migration was later
      // renamed (e.g. 2026-06-18_answer_price_modifiers); the old marker is
      // never cleaned up, so its unrecognised id must not read as "newer".
      await createTestListing({ name: "Orphan Marker Survivor" });
      const recorded = await exportInSnapshot("schema_migrations");
      const dump =
        `${recorded}\n` +
        `INSERT INTO "schema_migrations" ("id", "description", "applied_at") ` +
        `VALUES ('2026-06-18_answer_price_modifiers', 'Renamed since', '2026-06-18T00:00:00.000Z');\n` +
        `${await exportInSnapshot("listings")}\n`;

      await restoreFromSql(dump);

      expect(await listingCount()).toBe(1);
    });

    it("an unknown column with no pending migration fails instead of being re-added", async () => {
      // The dump records every known migration, so nothing pending could
      // consume a stray column — it is corruption, and the INSERT must fail.
      const recorded = await exportInSnapshot("schema_migrations");
      const dump =
        `${recorded}\n` +
        `INSERT INTO "holidays" ("id", "date", "stray_col") VALUES (1, '2026-01-01', 'x');\n`;

      await expect(restoreFromSql(dump)).rejects.toThrow(PostResetError);
      const holidayColumns = await queryAll<{ name: string }>(
        sql`SELECT name FROM pragma_table_info('holidays')`,
      );
      assert(!holidayColumns.map((c) => c.name).includes("stray_col"));
    });
  });
});
