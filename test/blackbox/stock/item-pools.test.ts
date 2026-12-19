import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  addItem,
  changeItem,
  itemBody,
  itemRefusal,
  listedItems,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { raced, refusalOf } from "#test/blackbox/stock/locations.ts";
import { addPool, POOLS_PATH } from "#test/blackbox/stock/pools.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

describeWithEnv("stock item pools", { db: true }, () => {
  it("changes one pool, refuses a stale or missing pool and clears with null", async () => {
    const room = await stockRoom();
    const { api } = room;
    const first = await addPool(api, "Bell tents");
    const second = await addPool(api, "Large tents");
    const tent = await addItem(api, itemBody(room, { pool_id: first.id }));
    expect(tent.pool_id).toBe(first.id);
    const set = (revision: number, pool_id: number | null) =>
      changeItem(api, tent.id, { pool_id, revision });
    const changed = { ...tent, pool_id: second.id, revision: 2 };
    expect(savedItem(await set(1, second.id))).toEqual(changed);
    expect(refusalOf(await set(1, null))).toEqual(itemRefusal("stale"));
    expect(refusalOf(await set(2, 999))).toEqual(itemRefusal("pool_missing"));
    expect(await listedItems(api)).toEqual([changed]);
    const cleared = { ...tent, pool_id: null, revision: 3 };
    expect(savedItem(await set(2, null))).toEqual(cleared);
    expect(await listedItems(api)).toEqual([cleared]);
  });

  it("commits either the pool deletion or the item edit, never both", async () => {
    const room = await stockRoom();
    const { api } = room;
    const pool = await addPool(api, "Bell tents");
    const tent = await addItem(api, itemBody(room));
    const path = `${POOLS_PATH}/${pool.id}`;
    const answers = await raced([
      api.del(path, { confirm_identifier: pool.name }),
      changeItem(api, tent.id, { pool_id: pool.id, revision: tent.revision }),
    ]);
    const status = await api.statusOf("GET", path);
    expect([status, answers, await listedItems(api)]).toEqual(
      status === 404
        ? [404, [[200, null], itemRefusal("pool_missing")], [tent]]
        : [
            200,
            [
              [200, null],
              [409, t("stock.pool.error.pool_in_use")],
            ],
            [{ ...tent, pool_id: pool.id, revision: 2 }],
          ],
    );
  });

  it("checks the pool without an extra database call", async () => {
    const room = await stockRoom();
    const { api } = room;
    const pool = await addPool(api, "Bell tents");
    const create = (sku: string, pool_id: number | null) =>
      measureWarmRequest(
        () => api.get(PATH),
        () => addItem(api, itemBody(room, { pool_id, sku })),
      );
    const plain = await create("TENT-1", null);
    const member = await create("TENT-2", pool.id);
    expect(plain.result.pool_id).toBeNull();
    expect(member.result.pool_id).toBe(pool.id);
    expect(member.calls).toBeGreaterThan(0);
    expect(member.calls).toBeLessThanOrEqual(plain.calls);
  });
});
