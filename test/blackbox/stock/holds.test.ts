import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { sql } from "#db/sql.ts";
import { once } from "#fp";
import { stockHoldApi } from "#shared/admin-api-stock.ts";
import { expectJson } from "#test/blackbox/api.ts";
import type { App, Page } from "#test/blackbox/driver.ts";
import { activityLog, refusedPage } from "#test/blackbox/settings.ts";
import {
  disableBeforeWrite,
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  changeItem,
  errorOf,
  itemBody,
  itemRefusal,
  LIST,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { withSetting } from "#test-utils/settings.ts";

const feature = "/admin/features/warehouse";
const setup = async () => {
  const room = await stockRoom();
  const item = await addItem(room.api, itemBody(room));
  const read = () => room.api.get(`${PATH}/${item.id}/holds`);
  const disable = () => room.app.submit(feature, { enabled: "false" });
  return { ...room, disable, item, read };
};

const expectDisableRefused = async (app: App, page: Page) => {
  const refused = refusedPage(
    await app.submitPage(page, feature, { enabled: "false" }),
    409,
  );
  expect(refused.html).toContain("Release all holds or wait until they end");
};

const holdEvents = (log: string) => log.match(/Stock item '[^']+' [^<]+ hold/g);

describeWithEnv("named stock holds", { db: true }, () => {
  it("keeps one sealed recipient and returns the current hold on a retry, even after release", async () => {
    const { api, app, item, read } = await setup();
    const body = holdBody(item, "  Ada Moss  ");
    const submit = () => api.post(HOLD_API, body);
    const [first, retry] = (await Promise.all([submit(), submit()])).toSorted(
      (a, b) => b.status - a.status,
    );
    const { hold } = expectJson(first!, 201, stockHoldApi.createResponseSchema);
    expect(first!.body).toEqual({ hold, replayed: false });
    expect(hold).toMatchObject({
      held_for: "Ada Moss",
      last_day: body.last_day,
      outcome: "open",
      quantity: 1,
      revision: 1,
      stock_item_id: item.id,
    });
    expect(retry).toEqual({ body: { hold, replayed: true }, status: 200 });
    expect(await read()).toEqual({ body: { holds: [hold] }, status: 200 });
    const stored = await rawDbClient().execute(
      sql`SELECT held_for FROM stock_holds WHERE id = ${hold.id}`,
    );
    expect(stored.rows[0]!.held_for).not.toContain("Ada Moss");
    const placed = `Stock item '${item.name}' placed on hold`;
    expect(holdEvents(await activityLog(app))).toEqual([placed]);
    for (const changed of [
      { held_for: "Grace" },
      { last_day: "2099-02-02" },
      { quantity: 2 },
      { revision: 2 },
      { stock_item_id: item.id + 1 },
    ]) {
      expect(await api.post(HOLD_API, { ...body, ...changed })).toMatchObject({
        body: { code: "idempotency_conflict" },
        status: 409,
      });
    }
    for (const wrong of [{ revision: 2 }, { stock_item_id: item.id + 1 }]) {
      expect(await releaseHold(api, { ...hold, ...wrong })).toMatchObject({
        body: { code: "stale" },
        status: 409,
      });
    }
    const released = { ...hold, outcome: "released", revision: 2 };
    expect(await releaseHold(api, hold)).toEqual({
      body: { hold: released },
      status: 200,
    });
    expect((await releaseHold(api, released)).status).toBe(409);
    expect(await submit()).toEqual({
      body: { hold: released, replayed: true },
      status: 200,
    });
    expect((await read()).body).toEqual({ holds: [] });
    const log = await activityLog(app);
    expect(holdEvents(log)).toEqual([
      `Stock item '${item.name}' released from hold`,
      placed,
    ]);
    expect(log).not.toContain("Ada Moss");
  });

  it("rejects bad commands and a stale item without consuming the request key", async () => {
    const { api, item } = await setup();
    const body = holdBody(item);
    for (const change of [
      { held_for: " " },
      { quantity: undefined },
      { quantity: 0 },
      { quantity: -1 },
      { quantity: 1.5 },
      { quantity: "1" },
      { quantity: 1_000_001 },
      { first_day: body.last_day },
      { revision: 0 },
      { idempotency_key: "!" },
      { last_day: "2026-02-29" },
      { last_day: "9999-12-31" },
      { last_day: "2000-01-01" },
    ]) {
      expect((await api.post(HOLD_API, { ...body, ...change })).status).toBe(
        422,
      );
    }
    expect(
      (await api.post(HOLD_API, { ...body, stock_item_id: item.id + 1 }))
        .status,
    ).toBe(404);
    expect(await api.post(HOLD_API, { ...body, revision: 2 })).toMatchObject({
      body: { code: "stale" },
      status: 409,
    });
    const hold = await placeHold(
      api,
      item,
      body.held_for,
      body.last_day,
      body.quantity,
      body.idempotency_key,
    );
    const path = `${HOLD_API}/${hold.id}/release`;
    expect(
      (
        await api.post(path, {
          outcome: "released",
          revision: 1,
          stock_item_id: item.id,
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await api.post(`${HOLD_API}/${hold.id + 1}/release`, {
          revision: 1,
          stock_item_id: item.id,
        })
      ).status,
    ).toBe(404);
    expect((await api.get(`${PATH}/${item.id + 1}/holds`)).status).toBe(404);
  });

  it("frees the whole batch at site midnight after a 23-hour day", async () => {
    using clock = new FakeTime("2026-03-29T00:00:00Z");
    const room = await stockRoom();
    const { api, app } = room;
    const cables = await addBulkItem(room);
    await withSetting({ timezone: "Europe/London" }, async () => {
      const lastDay = "2026-03-29";
      const request = [
        cables,
        "Sima",
        lastDay,
        cables.quantity,
        crypto.randomUUID(),
      ] as const;
      const hold = await placeHold(api, ...request);
      expect(hold).toMatchObject({
        first_day: lastDay,
        last_day: lastDay,
        outcome: "open",
        quantity: 12,
      });
      const itemPage = `${LIST}/${cables.id}`;
      clock.tick(23 * 3600 * 1000 - 1);
      expect((await app.get(itemPage)).html).toContain("Sima");
      expect((await api.post(HOLD_API, holdBody(cables))).status).toBe(409);
      clock.tick(1);
      expect((await app.get(itemPage)).html).not.toContain("Sima");
      expect(await api.post(HOLD_API, holdBody(...request))).toEqual({
        body: { hold, replayed: true },
        status: 200,
      });
      expect(await api.get(`${PATH}/${cables.id}/holds`)).toEqual({
        body: { holds: [] },
        status: 200,
      });
      expect(holdEvents(await activityLog(app))).toEqual([
        `Stock item '${cables.name}' placed on hold`,
      ]);
      expect((await releaseHold(api, hold)).status).toBe(409);
      expect((await placeHold(api, cables)).first_day).toBe("2026-03-30");
    });
  });

  it("keeps a whole hold through repair and prevents a change to the count or use", async () => {
    const { api, item, read } = await setup();
    const hold = await placeHold(api, item);
    const path = `${PATH}/${item.id}`;
    for (const event of ["check_out", "dispatch_transfer", "retire"] as const) {
      expect(errorOf(await moveItem(api, item.id, event, 1))).toEqual(
        itemRefusal("has_hold"),
      );
    }
    expect(
      errorOf(
        await changeItem(api, item.id, { revision: 1, tracking_mode: "bulk" }),
      ),
    ).toEqual(itemRefusal("has_hold"));
    const repair = savedItem(
      await moveItem(api, item.id, "start_maintenance", 1),
    );
    expect(repair.status).toBe("maintenance");
    expect((await read()).body).toEqual({ holds: [hold] });
    expect((await releaseHold(api, hold)).status).toBe(200);
    expect(await api.post(HOLD_API, holdBody(repair))).toMatchObject({
      body: { code: "hold_unavailable" },
      status: 409,
    });
    const retired = savedItem(
      await moveItem(api, item.id, "retire", repair.revision),
    );
    expect(
      (await api.del(path, { confirm_identifier: retired.name })).status,
    ).toBe(200);
    expect(
      (
        await rawDbClient().execute(
          sql`SELECT id FROM stock_holds WHERE stock_item_id = ${item.id}`,
        )
      ).rows,
    ).toEqual([]);
  });

  it("refuses an empty batch, then protects its quantity but not an unrelated edit", async () => {
    const room = await stockRoom();
    const { api } = room;
    const empty = await addBulkItem(room, { quantity: 0 });
    const attempt = holdBody(empty, "Ada", undefined, 1);
    expect((await api.post(HOLD_API, attempt)).status).toBe(409);
    const filled = savedItem(
      await changeItem(api, empty.id, { quantity: 3, revision: 1 }),
    );
    await placeHold(api, filled);
    expect(
      errorOf(await changeItem(api, filled.id, { quantity: 2, revision: 2 })),
    ).toEqual(itemRefusal("has_hold"));
    expect(
      savedItem(
        await changeItem(api, filled.id, { name: "Three leads", revision: 2 }),
      ),
    ).toMatchObject({ name: "Three leads", quantity: 3, status: "reserved" });
  });

  it("blocks a stale disable form while a hold is live and keeps the saved stock after disable", async () => {
    const { app, api, disable, item, read } = await setup();
    const old = await app.get(feature);
    const hold = await placeHold(api, item);
    await expectDisableRefused(app, old);
    expect((await read()).status).toBe(200);
    await releaseHold(api, hold);
    await disable();
    expect((await read()).status).toBe(403);
    expect((await api.post(HOLD_API, holdBody(item))).status).toBe(403);
    expect((await releaseHold(api, hold)).status).toBe(403);
    await app.submit(feature, { enabled: "true" });
    expect((await api.get(`${PATH}/${item.id}`)).body).toMatchObject({ item });
  });

  it("checks the switch again if the owner disables Warehouse just before a hold", async () => {
    const { api, item } = await setup();
    using _off = disableBeforeWrite();
    const result = await api.post(HOLD_API, holdBody(item));
    expect(result).toMatchObject({
      body: { code: "warehouse_disabled" },
      status: 403,
    });
    expect(
      (
        await rawDbClient().execute(
          sql`SELECT id FROM stock_holds WHERE stock_item_id = ${item.id}`,
        )
      ).rows,
    ).toEqual([]);
  });

  it("refuses an old release request if the last hold ends and Warehouse goes off first", async () => {
    const { api, item } = await setup();
    const hold = await placeHold(api, item);
    expect((await releaseHold(api, hold)).status).toBe(200);
    using _off = disableBeforeWrite();
    const result = await releaseHold(api, hold);
    expect(result).toMatchObject({
      body: { code: "warehouse_disabled" },
      status: 403,
    });
  });

  it("blocks disable if a hold wins between the feature page check and the write", async () => {
    const { app, api, item, read } = await setup();
    const page = await app.get(feature);
    // The refusal page reads usage again. Only one request races the save.
    const claim = once(() => placeHold(api, item));
    using _claim = aroundDbRead(
      (statement) =>
        statement.includes("SELECT json_object") &&
        statement.includes("stock_holds"),
      async (query) => {
        const usage = await query();
        await claim();
        return usage;
      },
    );
    await expectDisableRefused(app, page);
    expect(await read()).toMatchObject({
      body: { holds: [{ held_for: "Ada" }] },
      status: 200,
    });
  });
});
