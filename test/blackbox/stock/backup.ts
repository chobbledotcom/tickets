import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { hmacHashSync } from "#crypto/hashing.ts";
import { sql, sqlName } from "#db/sql.ts";
import { StockHoldRowSchema } from "#shared/stock/hold-wire.ts";
import { unzipSync } from "#shared/zip.ts";
import { expectJson } from "#test/blackbox/api.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import {
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  link,
  listedItems,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  addPool,
  linkPoolListing,
  POOLS_PATH,
} from "#test/blackbox/stock/pools.ts";
import {
  cancelReservation,
  reserve,
  reserveForm,
  stockBooking,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { expectEncryptedAtRest } from "#test-utils/assertions.ts";
import {
  appliedMigrationIds,
  indexExists,
  runUpgradeFromRelease,
  simulateUpgradeFromRelease,
} from "#test-utils/migrations.ts";
import { rawDbClient, runWrite, runWriteBatch } from "#test-utils/raw-db.ts";

const PREVIOUS = "Add named stock holds.";
const POOL_MIGRATION = "2026-12-21_stock_pools";
const BEFORE_LINKS = "Add stock pools and optional membership.";
const LINK_MIGRATION = "2026-12-22_stock_pool_listings";
const BEFORE_RESERVATIONS =
  "Link stock pools to listings with a quantity per booking.";
const RESERVATIONS = "2026-12-24_booking_stock";
const BEFORE_QUANTITY = "Reserve stock items for bookings.";
const QUANTITY = "2026-12-25_stock_allocation_quantity";

const reservationHistory = async () => {
  const result = await rawDbClient().execute(sql`
    SELECT id, stock_item_id, listing_attendee_id, item_revision, revision,
           status, first_day, last_day, created, updated_at, quantity
    FROM stock_allocations ORDER BY id`);
  return result.rows;
};

/** The backup suite supplies the ZIP operations. The operator uses the admin API. */
export const stockBackupCases = (
  backup: () => Promise<Uint8Array>,
  restore: (zip: Uint8Array) => Promise<void>,
) => {
  it("upgrades a booking with no reservations both in place and from a backup", async () => {
    const { app, id, unit } = await unitBooking();
    const triggers = await rawDbClient().execute(sql`
      SELECT name FROM sqlite_master WHERE type = 'trigger'
        AND sql LIKE '%stock_allocations%'`);
    await runWriteBatch([
      ...triggers.rows.map(
        ({ name }) => sql`DROP TRIGGER ${sqlName(String(name))}`,
      ),
      sql`DROP TABLE stock_allocations`,
    ]);
    await simulateUpgradeFromRelease(BEFORE_RESERVATIONS, RESERVATIONS);
    const zip = await backup();
    const check = async () => {
      await reserve(app, id, unit.sku);
      expect(await appliedMigrationIds()).toContain(RESERVATIONS);
      expect(await indexExists("idx_stock_allocations_item")).toBe(true);
      expect(await indexExists("idx_stock_allocations_booking")).toBe(true);
      expect(await indexExists("idx_stock_allocations_revision")).toBe(true);
      const rows = await reservationHistory();
      expect(rows.map((row) => row.status)).toEqual(["reserved"]);
      await expect(
        runWrite(sql`DELETE FROM listing_attendees WHERE attendee_id = ${id}`),
      ).rejects.toThrow("The booking has reserved stock");
      expect(await reservationHistory()).toEqual(rows);
    };
    await check();
    await restore(zip);
    await check();
  });

  it("gives old reserved and cancelled items quantity one on upgrade and restore and keeps their retry keys", async () => {
    const { api, app, id, unit } = await unitBooking();
    const { booking } = await stockBooking(app, id);
    await reserve(app, id, unit.sku);
    await cancelReservation(app, id, unit.sku);
    const event = await addListing(api, {
      date: "2099-03-02T12:00:00Z",
      max_attendees: 5,
      name: "Picnic",
    });
    await link(api, event.id, unit, 1);
    const guest = await addBooking(api, event, { name: "Private guest" });
    const dated = await stockBooking(app, guest);
    await reserve(app, guest, unit.sku);
    const rows = await reservationHistory();
    expect(rows).toMatchObject([
      {
        first_day: null,
        last_day: null,
        listing_attendee_id: Number(booking),
        quantity: 1,
        revision: 2,
        status: "cancelled",
        stock_item_id: unit.id,
      },
      {
        first_day: "2099-03-02",
        last_day: "2099-03-02",
        listing_attendee_id: Number(dated.booking),
        quantity: 1,
        revision: 1,
        status: "reserved",
        stock_item_id: unit.id,
      },
    ]);
    await runWrite(sql`ALTER TABLE stock_allocations DROP COLUMN quantity`);
    await simulateUpgradeFromRelease(BEFORE_QUANTITY, QUANTITY);
    const zip = await backup();
    const dump = new TextDecoder().decode(
      unzipSync(zip)["stock_allocations.sql"],
    );
    expect(dump).not.toContain("Private guest");
    expect(dump).not.toContain(unit.sku);
    await stockBooking(app, guest);
    expect(await appliedMigrationIds()).toContain(QUANTITY);
    expect(await reservationHistory()).toEqual(rows);
    await runWrite(sql`DELETE FROM stock_allocations`);
    await restore(zip);
    await runUpgradeFromRelease(BEFORE_RESERVATIONS, RESERVATIONS);
    expect(await reservationHistory()).toEqual(rows);
    await expect(
      runWrite(sql`UPDATE stock_allocations SET item_revision =
        (SELECT item_revision FROM stock_allocations WHERE status = 'cancelled')
        WHERE status = 'reserved'`),
    ).rejects.toThrow(
      "UNIQUE constraint failed: stock_allocations.stock_item_id, stock_allocations.item_revision",
    );
    await cancelReservation(app, guest, unit.sku);
    const after = await reservationHistory();
    expect(after.map((row) => row.status)).toEqual(["cancelled", "cancelled"]);
  });

  it("keeps exact batch quantities on restore and repeat upgrade", async () => {
    const room = await unitBooking();
    const { app, id } = room;
    const { sku } = await addBulkItem(room);
    const reserveBatch = async (quantity: string) => {
      const { fields, path } = await reserveForm(app, id, sku);
      const response = await app.postRaw(path, { ...fields, quantity });
      expect(response.status).toBe(302);
    };
    await reserveBatch("3");
    await cancelReservation(app, id, sku);
    await reserveBatch("7");
    const rows = await reservationHistory();
    expect(rows).toMatchObject([
      { quantity: 3, status: "cancelled" },
      { quantity: 7, status: "reserved" },
    ]);
    const zip = await backup();
    await runWrite(sql`DELETE FROM stock_allocations`);
    await restore(zip);
    await runUpgradeFromRelease(BEFORE_QUANTITY, QUANTITY);
    expect(await reservationHistory()).toEqual(rows);
  });

  it("refuses invalid reservation dates, states, quantities and revisions", async () => {
    const { app, id, unit } = await unitBooking();
    await reserve(app, id, unit.sku);
    for (const statement of [
      sql`UPDATE stock_allocations SET first_day = '2099-01-01'`,
      sql`UPDATE stock_allocations SET last_day = '2099-01-01'`,
      sql`UPDATE stock_allocations SET first_day = '2099-01-02', last_day = '2099-01-01'`,
      sql`UPDATE stock_allocations SET first_day = '2099-02-29', last_day = '2099-03-01'`,
      sql`UPDATE stock_allocations SET first_day = '2099-02-01', last_day = '2099-02-29'`,
      sql`UPDATE stock_allocations SET status = 'released'`,
      sql`UPDATE stock_allocations SET quantity = 0`,
      sql`UPDATE stock_allocations SET quantity = -1`,
      sql`UPDATE stock_allocations SET quantity = 1.5`,
      sql`UPDATE stock_allocations SET quantity = 'many'`,
      sql`UPDATE stock_allocations SET item_revision = 0`,
      sql`UPDATE stock_allocations SET revision = 0`,
    ]) {
      await expect(runWrite(statement)).rejects.toThrow(
        "CHECK constraint failed",
      );
    }
  });

  it("leaves existing items outside a pool on upgrade and on restore", async () => {
    const room = await stockRoom();
    const item = await addBulkItem(room);
    await runWriteBatch([
      sql`DROP INDEX idx_stock_items_pool`,
      sql`ALTER TABLE stock_items DROP COLUMN pool_id`,
      sql`DROP TABLE stock_pools`,
    ]);
    await simulateUpgradeFromRelease(PREVIOUS, POOL_MIGRATION);
    const zip = await backup();

    const ungrouped = [{ ...item, pool_id: null }];
    expect(await listedItems(room.api)).toEqual(ungrouped);
    expect(await appliedMigrationIds()).toContain(POOL_MIGRATION);
    expect(await indexExists("idx_stock_items_pool")).toBe(true);
    expect(await indexExists("idx_stock_pools_name")).toBe(true);
    await addPool(room.api, item.name);
    expect(await listedItems(room.api)).toEqual(ungrouped);

    await restore(zip);
    expect(await listedItems(room.api)).toEqual(ungrouped);
    expect(await room.api.get(POOLS_PATH)).toEqual({
      body: { "stock-pools": [] },
      status: 200,
    });
  });

  it("keeps the sealed pool name, unique index and member on a repeat upgrade and restore", async () => {
    const room = await stockRoom();
    const { api } = room;
    await addPool(api, "Other stock");
    const pool = await addPool(api, "Sound cables");
    const member = await addBulkItem(room, { pool_id: pool.id });
    const stored = async () => {
      const result = await rawDbClient().execute(sql`
        SELECT stockPool.name, stockPool.name_index, stockItem.pool_id
        FROM stock_items AS stockItem
        JOIN stock_pools AS stockPool ON stockPool.id = stockItem.pool_id
        WHERE stockItem.id = ${member.id}`);
      return result.rows;
    };
    const before = await stored();
    const [row] = before;
    expectEncryptedAtRest(v.parse(v.string(), row?.name));
    expect(row?.name_index).toBe(hmacHashSync("SOUND CABLES"));
    expect(row?.pool_id).toBe(pool.id);
    await runUpgradeFromRelease(PREVIOUS, POOL_MIGRATION);
    expect(await stored()).toEqual(before);

    const zip = await backup();
    await runWriteBatch([
      sql`UPDATE stock_items SET pool_id = NULL`,
      sql`DELETE FROM stock_pools`,
    ]);
    await restore(zip);
    expect(await stored()).toEqual(before);
    expect(await api.get(`${POOLS_PATH}/${pool.id}`)).toEqual({
      body: { pool },
      status: 200,
    });
    expect(await listedItems(api)).toEqual([{ ...member, pool_id: pool.id }]);
    await expect(
      runWrite(sql`INSERT INTO stock_pools (name, name_index)
        SELECT name, name_index FROM stock_pools WHERE id = ${pool.id}`),
    ).rejects.toThrow("UNIQUE constraint failed: stock_pools.name_index");
  });

  it("keeps old item links and starts pools without links on upgrade and restore", async () => {
    const room = await stockRoom();
    const { api, listing } = room;
    const pool = await addPool(api, "Cables");
    const item = await addBulkItem(room, { pool_id: pool.id });
    await runWriteBatch([
      sql`INSERT INTO stock_item_listings (stock_item_id, listing_id, quantity_required)
          VALUES (${item.id}, ${listing.id}, 10001)`,
      sql`DROP TABLE stock_pool_listings`,
    ]);
    await simulateUpgradeFromRelease(BEFORE_LINKS, LINK_MIGRATION);
    const zip = await backup();
    const checkLinks = async () => {
      expect(await api.get(`${POOLS_PATH}/${pool.id}/listings`)).toEqual({
        body: { listings: [] },
        status: 200,
      });
      expect(await api.get(`${PATH}/${item.id}/listings`)).toEqual({
        body: {
          listings: [
            {
              listing_id: listing.id,
              quantity_required: 10_001,
              stock_item_id: item.id,
            },
          ],
        },
        status: 200,
      });
      expect(await appliedMigrationIds()).toContain(LINK_MIGRATION);
      expect(await indexExists("idx_stock_pool_listings_pair")).toBe(true);
      expect(await indexExists("idx_stock_pool_listings_listing")).toBe(true);
    };
    await checkLinks();
    const linked = await linkPoolListing(api, pool.id, listing.id);
    expect(linked.status).toBe(201);
    await restore(zip);
    await checkLinks();
  });

  it("keeps a pool link above the input limit through a repeat upgrade and restore", async () => {
    const { api, listing } = await stockRoom();
    const pool = await addPool(api, "Canvas");
    const add = (quantity: number) =>
      runWrite(sql`INSERT INTO stock_pool_listings (pool_id, listing_id, quantity_required)
          VALUES (${pool.id}, ${listing.id}, ${quantity})`);
    await expect(add(0)).rejects.toThrow("CHECK constraint failed");
    await add(10_001);
    await runUpgradeFromRelease(BEFORE_LINKS, LINK_MIGRATION);
    const zip = await backup();
    await runWrite(sql`DELETE FROM stock_pool_listings`);
    await restore(zip);

    const path = `${POOLS_PATH}/${pool.id}/listings`;
    const row = {
      listing_id: listing.id,
      pool_id: pool.id,
      quantity_required: 10_001,
    };
    expect(await api.get(path)).toEqual({
      body: { listings: [row] },
      status: 200,
    });
    await expect(add(2)).rejects.toThrow("UNIQUE constraint failed");
    const corrected = await api.put(`${path}/${listing.id}`, {
      quantity_required: 2,
    });
    expect(corrected.status).toBe(200);
    expect((await api.get(path)).body).toEqual({
      listings: [{ ...row, quantity_required: 2 }],
    });
  });

  it("restores stock from before named holds without a claim", async () => {
    const room = await stockRoom();
    const item = await addBulkItem(room);
    await runWrite(sql`DROP TABLE stock_holds`);
    await simulateUpgradeFromRelease(
      "Allow service events without linked listings.",
      "2026-12-20_named_stock_holds",
    );
    await restore(await backup());
    expect(await listedItems(room.api)).toEqual([item]);
    expect((await placeHold(room.api, item)).quantity).toBe(item.quantity);
  });

  it("restores open and released holds with the original seals, ids, revisions and retry keys", async () => {
    const room = await stockRoom();
    const { api } = room;
    const item = await addBulkItem(room);
    const old = await placeHold(api, item, "Previous customer");
    expect((await releaseHold(api, old)).status).toBe(200);
    const body = holdBody(item, "Private customer");
    const path = "/api/admin/stock-holds";
    const { hold } = expectJson(
      await api.post(path, body),
      201,
      v.object({ hold: StockHoldRowSchema }),
    );
    const stored = async () => {
      const result = await rawDbClient().execute(sql`
        SELECT id, stock_item_id, item_revision, held_for, quantity, first_day,
               last_day, revision, idempotency_key, outcome
        FROM stock_holds ORDER BY id`);
      return result.rows;
    };
    const before = await stored();
    expect(before.map(({ outcome }) => outcome)).toEqual(["released", "open"]);
    const zip = await backup();
    const dump = new TextDecoder().decode(unzipSync(zip)["stock_holds.sql"]);
    expect(dump).not.toContain(old.held_for);
    expect(dump).not.toContain(body.held_for);
    expect(dump).toContain(body.idempotency_key);
    await runWrite(sql`DELETE FROM stock_holds`);
    await restore(zip);
    expect(await stored()).toEqual(before);
    expect(await api.get(`${PATH}/${item.id}/holds`)).toEqual({
      body: { holds: [hold] },
      status: 200,
    });
    expect(await api.post(path, body)).toEqual({
      body: { hold, replayed: true },
      status: 200,
    });
  });
};
