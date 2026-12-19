import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { sql } from "#db/sql.ts";
import { StockHoldRowSchema } from "#shared/stock/hold-wire.ts";
import { unzipSync } from "#shared/zip.ts";
import { expectJson } from "#test/blackbox/api.ts";
import {
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  listedItems,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { simulateUpgradeFromRelease } from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

/** The backup suite supplies the ZIP operations. The operator uses the admin API. */
export const stockHoldBackupCases = (
  backup: () => Promise<Uint8Array>,
  restore: (zip: Uint8Array) => Promise<void>,
) => {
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
