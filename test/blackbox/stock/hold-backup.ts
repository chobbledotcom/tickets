import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type * as v from "valibot";
import { sql } from "#db/sql.ts";
import { stockHoldApi } from "#features/stock/api-schema.ts";
import { firstOf } from "#shared/required-value.ts";
import type { StockHoldRowSchema } from "#shared/stock/hold-wire.ts";
import { unzipSync } from "#shared/zip.ts";
import {
  bookingRequest,
  cancelPath,
  holdRef,
  list,
  path,
  reviewed,
  saved,
} from "#test/blackbox/admin-api/stock-reservations.ts";
import { type Api, expectJson } from "#test/blackbox/api.ts";
import {
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import { addBulkItem, PATH, type Row } from "#test/blackbox/stock/items.ts";
import {
  cancelReservation,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import {
  appliedMigrationIds,
  indexExists,
  runUpgradeFromRelease,
  simulateUpgradeFromRelease,
} from "#test-utils/migrations.ts";
import { rawDbClient, runWrite, runWriteBatch } from "#test-utils/raw-db.ts";

const PREVIOUS = "Store the quantity of each stock reservation.";
const TRANSFER = "2026-12-26_named_hold_transfer";
const HANDOVER = "2026-12-27_stock_handover";
const LOSS = "2026-12-28_stock_loss";
const upgradeHandover = () =>
  runUpgradeFromRelease(
    "Link each transferred hold to its stock reservation.",
    HANDOVER,
  );
const upgradeLoss = () =>
  runUpgradeFromRelease("Check out and return reserved stock units.", LOSS);
const columns = sql`id, stock_item_id, item_revision, held_for, quantity,
  first_day, last_day, revision, idempotency_key, outcome`;
const stored = async () => {
  const result = await rawDbClient().execute(
    sql`SELECT ${columns} FROM stock_holds ORDER BY id`,
  );
  return result.rows;
};

/** The previous outcome check rejects a transfer even if the column exists. */
const beforeTransfer = async () => {
  await runWriteBatch([
    sql`DROP TRIGGER trg_stock_allocations_hold_delete`,
    sql`CREATE TABLE stock_holds_old (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stock_item_id INTEGER NOT NULL, item_revision INTEGER NOT NULL,
      held_for TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity >= 1),
      first_day TEXT NOT NULL, last_day TEXT NOT NULL CHECK (last_day >= first_day),
      revision INTEGER NOT NULL DEFAULT 1, idempotency_key TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('open', 'released'))
    )`,
    sql`INSERT INTO stock_holds_old (${columns}) SELECT ${columns} FROM stock_holds`,
    sql`DROP TABLE stock_holds`,
    sql`ALTER TABLE stock_holds_old RENAME TO stock_holds`,
    sql`CREATE INDEX idx_stock_holds_item_days ON stock_holds(stock_item_id, outcome, last_day, first_day)`,
    sql`CREATE INDEX idx_stock_holds_open ON stock_holds(last_day) WHERE outcome = 'open'`,
    sql`CREATE UNIQUE INDEX idx_stock_holds_idempotency ON stock_holds(idempotency_key)`,
  ]);
  await simulateUpgradeFromRelease(PREVIOUS, TRANSFER);
};

const claim = async (api: Api, item: Row, quantity: number) => {
  const body = holdBody(item, "Private customer", "2099-01-01", quantity);
  const { hold } = expectJson(
    await api.post(HOLD_API, body),
    201,
    stockHoldApi.createResponseSchema,
  );
  return { body, hold };
};

const transfer = async (
  api: Api,
  attendee: number,
  hold: v.InferOutput<typeof StockHoldRowSchema>,
) => {
  const request = await bookingRequest(
    api,
    attendee,
    hold.stock_item_id,
    hold.quantity,
  );
  const command = await reviewed(api, { ...request, hold: holdRef(hold) });
  const [allocation] = firstOf(
    saved(await api.post(path, command)),
    "Expected a reservation for the hold",
  );
  return allocation;
};

export const holdBackupCases = (
  backup: () => Promise<Uint8Array>,
  restore: (zip: Uint8Array) => Promise<void>,
) => {
  it("keeps transferred holds and replaces the old reservation check and booking guards", async () => {
    const room = await unitBooking();
    const { api, app, id, unit } = room;
    const batch = await addBulkItem(room);
    const old = await claim(api, batch, 3);
    await transfer(api, id, old.hold);
    await cancelReservation(app, id, batch.sku);
    const hold = await placeHold(api, unit);
    const reservation = await transfer(api, id, hold);
    const before = await list(api, id);
    const links = async () => {
      const records = await rawDbClient().execute(sql`
        SELECT id, allocation_id FROM stock_holds ORDER BY id`);
      return records.rows;
    };
    const savedLinks = await links();
    const checkout = sql`UPDATE stock_allocations SET status = 'checked_out'
      WHERE id = ${reservation.id}`;
    // Apply the old status check alongside the new one until the rebuild.
    await runWriteBatch([
      sql`ALTER TABLE stock_allocations ADD COLUMN old_rule INTEGER
        CHECK (status IN ('reserved', 'cancelled'))`,
      sql`DROP TRIGGER trg_listing_attendees_stock_update`,
      sql`CREATE TRIGGER trg_listing_attendees_stock_update
        BEFORE UPDATE OF quantity ON listing_attendees
        WHEN NEW.quantity <= 0 AND EXISTS (SELECT 1 FROM stock_allocations
          WHERE listing_attendee_id = OLD.id AND status = 'reserved')
        BEGIN SELECT RAISE(ABORT, 'The booking has reserved stock'); END`,
    ]);
    await expect(runWrite(checkout)).rejects.toThrow("CHECK constraint failed");
    await upgradeHandover();
    expect(await appliedMigrationIds()).toContain(HANDOVER);
    expect(await list(api, id)).toEqual(before);
    expect(await links()).toEqual(savedLinks);
    for (const name of ["item", "booking", "revision"]) {
      expect(await indexExists(`idx_stock_allocations_${name}`)).toBe(true);
    }
    await runWriteBatch([
      checkout,
      sql`UPDATE stock_items SET status = 'checked_out' WHERE id = ${unit.id}`,
    ]);
    const remove = sql`DELETE FROM listing_attendees WHERE attendee_id = ${id}`;
    const zero = sql`UPDATE listing_attendees SET quantity = 0 WHERE attendee_id = ${id}`;
    for (const write of [zero, remove]) {
      await expect(runWrite(write)).rejects.toThrow(
        "The booking has reserved stock",
      );
    }
    const zip = await backup();
    await restore(zip);
    await upgradeHandover();
    await upgradeLoss();
    expect(await appliedMigrationIds()).toContain(LOSS);
    await expect(
      runWrite(
        sql`UPDATE stock_allocations SET status = 'bogus' WHERE id = ${reservation.id}`,
      ),
    ).rejects.toThrow("CHECK constraint failed");
    expect((await list(api, id)).reservations).toContainEqual({
      ...reservation,
      status: "checked_out",
    });
    expect(await links()).toEqual(savedLinks);
    await runWriteBatch([
      sql`UPDATE stock_allocations SET status = 'lost' WHERE id = ${reservation.id}`,
      sql`UPDATE stock_items SET status = 'missing' WHERE id = ${unit.id}`,
      remove,
    ]);
    expect(await links()).toEqual([]);
  });

  it("does not give a deleted reservation id to a new reservation after upgrade", async () => {
    const room = await unitBooking();
    const { api, app, id, unit } = room;
    const item = await addBulkItem(room);
    const old = await transfer(api, id, await placeHold(api, item));
    await cancelReservation(app, id, item.sku);
    await runWrite(sql`DELETE FROM stock_allocations WHERE id = ${old.id}`);
    await upgradeHandover();
    const next = await transfer(api, id, await placeHold(api, unit));
    expect(next.id).toBeGreaterThan(old.id);
    const stale = await api.post(cancelPath, {
      attendee_id: id,
      listing_attendee_id: old.listing_attendee_id,
      reservation_id: old.id,
      revision: old.revision,
    });
    expect(stale.status).toBe(409);
    expect((await list(api, id)).reservations).toEqual([next]);
  });

  it("keeps open, expired and released holds with the original seals, ids, revisions and retry keys on upgrade and restore", async () => {
    const room = await unitBooking();
    const { api, id } = room;
    const item = await addBulkItem(room);
    const old = await placeHold(api, item, "Previous customer");
    expect((await releaseHold(api, old)).status).toBe(200);
    const expired = await placeHold(api, item, "Past customer");
    await runWrite(sql`UPDATE stock_holds SET id = id + 100,
      first_day = '2000-01-01', last_day = '2000-01-02' WHERE id = ${expired.id}`);
    const { body, hold } = await claim(api, item, 3);
    const before = await stored();
    expect(before.map(({ outcome }) => outcome)).toEqual([
      "released",
      "open",
      "open",
    ]);
    await beforeTransfer();
    const zip = await backup();
    const dump = new TextDecoder().decode(unzipSync(zip)["stock_holds.sql"]);
    expect(dump).not.toContain(old.held_for);
    expect(dump).not.toContain(body.held_for);
    expect(dump).toContain(body.idempotency_key);
    const check = async () => {
      expect(await api.get(`${PATH}/${item.id}/holds`)).toEqual({
        body: { holds: [hold] },
        status: 200,
      });
      expect(await appliedMigrationIds()).toContain(TRANSFER);
      expect(await stored()).toEqual(before);
      expect(await api.post(HOLD_API, body)).toEqual({
        body: { hold, replayed: true },
        status: 200,
      });
      expect((await transfer(api, id, hold)).quantity).toBe(3);
    };
    await check();
    await runWrite(sql`DELETE FROM stock_holds`);
    await restore(zip);
    await check();
  });

  it("keeps the transfer across restore, repeat upgrade and cancellation until the booking goes", async () => {
    const room = await unitBooking();
    const { api, app, id } = room;
    const item = await addBulkItem(room);
    const other = await placeHold(
      api,
      item,
      "Another customer",
      "2099-01-01",
      1,
    );
    const { body, hold } = await claim(api, item, 2);
    const allocation = await transfer(api, id, hold);
    const before = await stored();
    const zip = await backup();
    await runWrite(sql`DELETE FROM stock_allocations`);
    await restore(zip);
    await runUpgradeFromRelease(PREVIOUS, TRANSFER);
    expect(await stored()).toEqual(before);
    await expect(
      runWrite(sql`UPDATE stock_holds SET outcome = 'transferred',
        allocation_id = ${allocation.id} WHERE id = ${other.id}`),
    ).rejects.toThrow("UNIQUE constraint failed: stock_holds.allocation_id");
    await cancelReservation(app, id, item.sku);
    expect(await api.post(HOLD_API, body)).toEqual({
      body: {
        hold: {
          ...hold,
          allocation_id: allocation.id,
          outcome: "transferred",
          revision: hold.revision + 1,
        },
        replayed: true,
      },
      status: 200,
    });
    await runWrite(
      sql`DELETE FROM listing_attendees WHERE attendee_id = ${id}`,
    );
    expect(await stored()).toEqual(before.filter((row) => row.id === other.id));
    expect((await api.post(HOLD_API, body)).status).toBe(409);
  });
};
