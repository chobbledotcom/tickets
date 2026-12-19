import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { mapSequential, range } from "#fp";
import { t } from "#i18n";
import type { StockPoolRow } from "#shared/stock/pools.ts";
import type { Api } from "#test/blackbox/api.ts";
import {
  followed,
  READ_ONLY_ENV,
  redirectOf,
} from "#test/blackbox/settings.ts";
import {
  ALLOC_PATH,
  addPool,
  hire,
  linkItemListing,
  linkPoolListing,
  listedPools,
  POOLS_LIST,
  POOLS_PATH,
  pressStock,
  SAT,
} from "#test/blackbox/stock/allocations/helpers.ts";
import {
  confirmLoss,
  previewLoss,
} from "#test/blackbox/stock/allocations/loss.ts";
import { LIST } from "#test/blackbox/stock/items.ts";
import {
  openWarehouse,
  raced,
  refusalOf,
} from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";
import { withEnv } from "#test-utils/env.ts";

const POOL_NOT_FOUND = [404, "Pool not found"];

const removePool = (api: Api, { id, name }: StockPoolRow) =>
  api.del(`${POOLS_PATH}/${id}`, { confirm_identifier: name });

describeWithEnv(
  "blackbox > stock pool and allocation edges",
  { db: true },
  () => {
    it("edits pools and attaches and detaches stock from either side", async () => {
      const room = await hire("Edge Hire");
      const { api, app, daily } = room;
      const empty = await addPool(api, "Empty Pool");
      const mixed = await addPool(api, "Mixed Pool");
      await room.unit("MIX-OK", { pool_id: mixed.id });
      const broken = await room.unit("MIX-BRK", { pool_id: mixed.id });
      await room.itemEvent(broken, "start_maintenance");
      const list = await app.get(POOLS_LIST);
      expect(list.status).toBe(200);
      expectIncludesAll(list.html, ["Empty Pool", "Mixed Pool"]);

      const pool = `${POOLS_LIST}/${empty.id}`;
      const edit = await app.get(`${pool}/edit`);
      expect(edit.status).toBe(200);
      const renamed = "Renamed Empty Pool";
      const saved = await app.submitPage(edit, `${pool}/edit`, {
        name: renamed,
      });
      expect((await followed(app, saved)).html).toContain(renamed);
      const form = await app.get(`${LIST}/new`);
      expect(form.status).toBe(200);
      expectIncludesAll(form.html, [renamed, "Mixed Pool"]);

      const listing = `/admin/listing/${daily.id}/stock`;
      const attach = `${listing}/pools`;
      const poolId = String(empty.id);
      const attached = await app.submit(
        listing,
        { poolId, quantityRequired: "1" },
        attach,
      );
      expect(attached.status).toBe(302);
      const linked = await app.get(listing);
      expect(linked.html).toContain(renamed);
      for (const [id, key] of [
        [poolId, "stock.pool.error.listing_already_attached"],
        ["99999", "stock.listing_stock.choose_pool"],
      ] as const) {
        const answer = await app.submitPage(linked, attach, {
          poolId: id,
          quantityRequired: "1",
        });
        expect((await followed(app, answer)).html).toContain(t(key));
      }

      const detach = async (page: string, resource: string) => {
        const action = `${resource}/listings/${daily.id}/detach`;
        expect(redirectOf(await app.submit(page, {}, action))).toContain(page);
      };
      await detach(listing, pool);
      await linkPoolListing(api, empty.id, daily.id);
      await detach(pool, pool);
      const loose = await room.unit("LOOSE-1");
      const item = `${LIST}/${loose.id}`;
      const added = await app.submit(listing, {
        quantityRequired: "1",
        stockItemId: String(loose.id),
      });
      expect(added.status).toBe(302);
      await detach(listing, item);
      await linkItemListing(api, loose.id, daily.id);
      await detach(item, item);

      using _readOnly = withEnv(READ_ONLY_ENV);
      const readOnly = await app.get(`${POOLS_LIST}/${mixed.id}`);
      expect(readOnly.status).toBe(200);
      expect(readOnly.html).not.toContain("/edit");
    });

    it("returns 404 if another owner deletes the pool after confirmation or lookup", async () => {
      const { api } = await openWarehouse();
      const gone = await addPool(api, "Gone");
      {
        using _removed = writeBeforeTransaction(
          sql`DELETE FROM stock_pools WHERE id = ${gone.id}`,
        );
        expect(refusalOf(await removePool(api, gone))).toEqual(POOL_NOT_FOUND);
      }
      const renamed = await addPool(api, "Gone Update");
      {
        using _removed = writeBeforeTransaction(
          sql`DELETE FROM stock_pools WHERE id = ${renamed.id}`,
        );
        const answer = await api.put(`${POOLS_PATH}/${renamed.id}`, {
          name: "Too Late",
        });
        expect(refusalOf(answer)).toEqual(POOL_NOT_FOUND);
      }
    });

    it("checks the pool name at confirmation, logs deletion once and serialises competing writes", async () => {
      const { api, app } = await openWarehouse();
      const remove = (pool: StockPoolRow) => removePool(api, pool);
      const pool = await addPool(api, "Race Del");
      const deletes = await raced([remove(pool), remove(pool)]);
      expect(deletes).toEqual([[200, null], POOL_NOT_FOUND]);
      const logHtml = (await app.get("/admin/log")).html;
      expect(logHtml.split("Stock pool 'Race Del' deleted")).toHaveLength(2);
      const other = await addPool(api, "Race Upd");
      const path = `${POOLS_PATH}/${other.id}`;
      const name = "Race Upd 2";
      const stale = [
        400,
        "Pool name does not match. Please provide the exact pool name in confirm_identifier.",
      ];
      const mismatch = [400, t("stock.pool.error.name_mismatch")];
      expect(refusalOf(await remove({ ...other, name }))).toEqual(stale);
      const [rename, deletion] = await Promise.all([
        api.put(path, { name }),
        remove(other),
      ]);
      const remaining = await listedPools(api);
      // The rename can commit before confirmation, after it, or after deletion.
      expect([
        [[200, null], stale, [{ id: other.id, name }]],
        [[200, null], mismatch, [{ id: other.id, name }]],
        [[200, null], [200, null], []],
        [POOL_NOT_FOUND, [200, null], []],
      ]).toContainEqual([refusalOf(rename), refusalOf(deletion), remaining]);
    });

    it("refuses invalid assignments, reports both kit blockers and warns only about future losses", async () => {
      const room = await hire("Stage Kit");
      const { api, app } = room;
      const parent = await room.unit("KIT-P1");
      const bulk = await room.bulk("KIT-BLK", 2);
      const broken = await room.unit("KIT-OOS", { item_kind: "accessory" });
      const booking = await room.book("API Customer", SAT);
      const undated = await room.book("Undated Customer", room.listing);
      const zero = await room.book("Zeroed Customer", room.listing);
      const edit = await app.submit(
        `${zero.path}/edit`,
        { noqty0: "1", qty0: "0" },
        zero.path,
      );
      expect(edit.status).toBe(302);
      const tab = await app.get(`${zero.path}/stock`);
      expect(tab.status).toBe(200);
      expect(tab.html).toContain(t("stock.allocation.no_bookings"));

      expect((await api.post(ALLOC_PATH, { stock_item_id: -1 })).status).toBe(
        400,
      );
      expect(
        refusalOf(
          await room.transition({ id: 999999, revision: 1 }, "check_out"),
        ),
      ).toEqual([404, "Allocation not found"]);
      for (const [line, item, code] of [
        [{ listingAttendeeId: 999999 }, parent, "booking_missing"],
        [booking, { id: 999999 }, "item_missing"],
        [zero, parent, "booking_no_quantity"],
      ] as const) {
        expect(refusalOf(await room.request(line, item))).toEqual([
          400,
          t(`stock.allocation.error.${code}`),
        ]);
      }
      await room.requireAccessory(parent, bulk, 3);
      await room.requireAccessory(parent, broken);
      await room.itemEvent(broken, "start_maintenance");
      expect(await room.blockedKit(booking, parent)).toMatchObject([
        {
          available: 2,
          conflict_day: SAT,
          reason: "insufficient_quantity",
          sku: "KIT-BLK",
        },
        { reason: "item_unavailable", sku: "KIT-OOS" },
      ]);
      const over = await room.request(undated, bulk, { quantity: 5 });
      expect(refusalOf(over)).toEqual([
        409,
        t("stock.allocation.error.insufficient_quantity_detail", {
          available: 2,
          requested: 5,
        }),
      ]);
      for (const item of [await room.unit("SOLO-U"), bulk]) {
        const out = await room.checkOut(booking, item);
        const loss = await confirmLoss(
          room.api,
          await previewLoss(room.api, out),
        );
        expect(loss.warnings).toEqual([]);
      }
    });

    it("batches large multi-item transitions without exceeding round-trip budgets", async () => {
      const room = await hire("Bulk Batch Hire");
      const { app } = room;
      const units = await mapSequential((i: number) =>
        room.unit(`BAT-${String(i).padStart(2, "0")}`),
      )(range(1, 17));
      const order = await room.book("Festival Order", SAT);
      for (const unit of units) {
        await room.reserve(order, unit);
      }
      const tab = await app.get(`${order.path}/stock`);
      expect(tab.status).toBe(200);
      const checkOutAll = t("stock.allocation.checkout_all", { count: 16 });
      expect(tab.html).toContain(checkOutAll);
      expect((await pressStock(app, tab, checkOutAll)).status).toBe(302);
      const outTab = await app.get(`${order.path}/stock`);
      const returnAll = t("stock.allocation.return_all", { count: 16 });
      expect((await pressStock(app, outTab, returnAll)).status).toBe(302);
      expect(
        (await room.list(`?attendee_id=${order.attendeeId}`)).every(
          (row) => row.status === "returned",
        ),
      ).toBe(true);
    });

    it("credits a direct member link without double-counting the pool on the Attendee Stock tab", async () => {
      const room = await hire("Combo Tent Hire");
      const { api, app, daily } = room;
      const pool = await addPool(api, "Combo Tents");
      const member = await room.unit("CMB-01", { pool_id: pool.id });
      await linkPoolListing(api, pool.id, daily.id);
      await linkItemListing(api, member.id, daily.id);
      const order = await room.book("Combo Guest", SAT);
      await room.reserve(order, member);
      const html = (await app.get(`${order.path}/stock`)).html;
      expectIncludesAll(html, [
        t("stock.allocation.requirement_progress", {
          allocated: 0,
          name: "Combo Tents",
          required: 1,
        }),
        t("stock.allocation.requirement_progress", {
          allocated: 1,
          name: `${member.sku} — ${member.name}`,
          required: 1,
        }),
      ]);
      // Once that unit is damaged, the Stock tab no longer counts it as ready.
      await room.itemEvent(member, "report_damaged");
      const damagedHtml = (await app.get(`${order.path}/stock`)).html;
      expectIncludesAll(damagedHtml, [
        t("stock.allocation.requirement_progress", {
          allocated: 0,
          name: "Combo Tents",
          required: 1,
        }),
        t("stock.allocation.requirement_progress", {
          allocated: 0,
          name: `${member.sku} — ${member.name}`,
          required: 1,
        }),
        t("stock.item_status.damaged"),
      ]);
    });
  },
);
