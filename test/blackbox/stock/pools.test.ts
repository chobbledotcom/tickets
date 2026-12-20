import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { makeCounter } from "#shared/counter.ts";
import { collectItemsAsync } from "#shared/fp-cells.ts";
import { StockPoolRowSchema } from "#shared/stock/pools.ts";
import { type Answer, expectApiError } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  activityLogEntries,
  errorOn,
  expectAbsentAll,
  expectRefusedForm,
  listRows,
  recordFacts,
  recordForms,
} from "#test/blackbox/record-pages.ts";
import {
  followed,
  READ_ONLY_ENV,
  redirectOf,
  refusedPage,
} from "#test/blackbox/settings.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  addRetiredItem,
  itemBody,
  LIST,
  moveItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  listedRows,
  openWarehouse,
  raced,
  refusalOf,
} from "#test/blackbox/stock/locations.ts";
import { addPool, POOLS_LIST, POOLS_PATH } from "#test/blackbox/stock/pools.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { writeBeforeTransaction } from "#test-utils/db-helpers/stub-transaction.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  measureWarmRequest,
  observeTransactions,
  recordQueries,
} from "#test-utils/record-queries.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

const { add, remove, save } = recordForms(POOLS_LIST);
const listedPools = listedRows(POOLS_PATH, "stock-pools", StockPoolRowSchema);
const notFound = [404, "Pool not found"];

const writeCost = async (write: () => Promise<Answer>) => {
  const { items, result } = await collectItemsAsync<string, Answer>(
    async (emit) => {
      using _trace = {
        [Symbol.dispose]: observeTransactions((s) => emit(s.sql)),
      };
      return await write();
    },
  );
  return { answer: result, statements: items.length };
};

describeWithEnv("stock pools", { db: true }, () => {
  it("shows a live hold but still counts the full batch as usable stock", async () => {
    const room = await stockRoom();
    const pool = await addPool(room.api, "Audio");
    const item = await addBulkItem(room, { pool_id: pool.id });
    await placeHold(room.api, item, "Team", "2099-01-01", 3);
    const overview = await room.app.get(`${POOLS_LIST}/${pool.id}`);
    expect(overview.html).toContain(t("stock.item_status.reserved"));
    expect(recordFacts(overview)).toEqual({
      Items: "1",
      "Out of service": "0",
      "Usable stock": "12",
    });
  });

  it("lets a manager create and rename pools but only the owner can delete one", async () => {
    const { api, app } = await openWarehouse();
    const manager = createApp(inProcess, await createTestManagerSession());
    expect((await manager.get(POOLS_LIST)).html).toContain(
      t("stock.pool.none"),
    );
    const created = await add(manager, { name: "Small tents" });
    const [pool] = await listedPools(api);
    const path = `${POOLS_LIST}/${pool!.id}`;
    expect(created.location).toContain(`${path}?flash=`);
    const empty = await followed(manager, created);
    expect(empty.html).toContain(t("stock.pool.members_none"));
    const name = "Bell tents";
    const changed = await save(manager, pool!.id, { name });
    expect((await followed(manager, changed)).html).toContain(name);
    expect((await manager.get(`${path}/delete`)).status).toBe(403);
    expect((await manager.get(`${path}/actions`)).html).not.toContain(
      `href="${path}/delete"`,
    );
    expect((await app.get(`${path}/actions`)).html).toContain(
      `href="${path}/delete"`,
    );
    for (const confirmation of ["Bell Tents", ` ${name} `]) {
      const wrong = await remove(app, pool!.id, confirmation);
      expect(errorOn(refusedPage(wrong))).toBe(
        t("stock.pool.error.name_mismatch"),
      );
    }
    expect(await listedPools(api)).toEqual([{ id: pool!.id, name }]);
    const deleted = await remove(app, pool!.id, name);
    expect(redirectOf(deleted)).toContain(`${POOLS_LIST}?flash=`);
    expect(await listedPools(api)).toEqual([]);
  });

  it("refuses duplicate names on both surfaces and keeps the rejected edit", async () => {
    const { api, app } = await openWarehouse();
    const first = await addPool(api, "Cables");
    const second = await addPool(api, "Speakers");
    const error = t("stock.pool.error.name_taken");
    const duplicate = { name: "  cAbLes  " };
    expectApiError(await api.post(POOLS_PATH, duplicate), 409, error);
    expectApiError(
      await api.put(`${POOLS_PATH}/${second.id}`, duplicate),
      409,
      error,
    );
    const bad = await add(app, duplicate);
    expect(errorOn(refusedPage(bad, 409))).toBe(error);
    await expectRefusedForm(
      app,
      `${POOLS_LIST}/${second.id}/edit`,
      { name: "CABLES" },
      error,
      { status: 409 },
    );
    expect(await api.get(POOLS_PATH)).toEqual({
      body: { "stock-pools": [first, second] },
      status: 200,
    });
    expect((await api.post(POOLS_PATH, { name: "   " })).status).toBe(422);
  });

  it("keeps identities and totals separate, without opening unrelated item data", async () => {
    const room = await stockRoom();
    const { api, app } = room;
    const pool = await addPool(api, "Tent one");
    const other = await addPool(api, "Other");
    const loose = await addItem(api, itemBody(room));
    const batch = await addBulkItem(room, {
      description: "Private note",
      pool_id: pool.id,
    });
    const unit = await addItem(
      api,
      itemBody(room, { pool_id: pool.id, sku: "UNIT" }),
    );
    const broken = await addBulkItem(room, {
      pool_id: pool.id,
      quantity: 8,
      sku: "BROKEN",
    });
    const spare = await addBulkItem(room, {
      pool_id: other.id,
      quantity: 4,
      sku: "SPARE",
    });
    expect(
      (await moveItem(api, broken.id, "report_damaged", broken.revision))
        .status,
    ).toBe(200);
    const reads: string[] = [];
    using _trace = { [Symbol.dispose]: recordQueries(reads) };
    using decoded = spy(TextDecoder.prototype, "decode");
    expect(await listRows(app, POOLS_LIST)).toEqual([
      [pool.name, "3", "13", "8"],
      [other.name, "1", "4", "0"],
    ]);
    expect(reads.filter((sql) => /stock_(pools|items)/.test(sql))).toHaveLength(
      1,
    );
    expect(decoded.calls.map((call) => call.returned)).not.toContain(batch.sku);
    const path = `${POOLS_LIST}/${pool.id}`;
    const overview = await app.get(path);
    expect(recordFacts(overview)).toEqual({
      Items: "3",
      "Out of service": "8",
      "Usable stock": "13",
    });
    expect(overview.html).toContain(`href="${LIST}/${unit.id}"`);
    expect(await listRows(app, path)).toEqual([
      [batch.sku, batch.name, room.bin.path, "Available", "12"],
      [unit.sku, unit.name, room.bin.path, "Available", "1"],
      [broken.sku, broken.name, room.bin.path, "Damaged", "8"],
    ]);
    const opened = decoded.calls.map((call) => call.returned);
    expect(opened).toContain(batch.sku);
    for (const unused of [loose.sku, spare.sku, batch.description]) {
      expect(opened).not.toContain(unused);
    }
    using _readOnly = withEnv(READ_ONLY_ENV);
    const list = await app.get(POOLS_LIST);
    expect(list.html).toContain(`href="${path}"`);
    expect(list.html).not.toContain(`href="${POOLS_LIST}/new"`);
    const details = await app.get(path);
    expect(details.html).toContain(batch.sku);
    expectAbsentAll(details.html, [
      `href="${path}/edit"`,
      `href="${path}/actions"`,
    ]);
  });

  it("retired members block deletion but contribute to neither supply count", async () => {
    const room = await stockRoom();
    const { api, app } = room;
    const pool = await addPool(api, "Old tents");
    const path = `${POOLS_LIST}/${pool.id}/delete`;
    const stale = await app.get(path);
    await addRetiredItem(api, itemBody(room, { pool_id: pool.id }));
    const error = t("stock.pool.error.pool_in_use");
    const current = await app.get(path);
    expect(errorOn(current)).toBe(error);
    expect(current.html).not.toContain('name="confirmIdentifier"');
    const sent = await app.submitPage(stale, path, {
      confirmIdentifier: pool.name,
    });
    expect(errorOn(refusedPage(sent, 409))).toBe(error);
    const answer = await api.del(`${POOLS_PATH}/${pool.id}`, {
      confirm_identifier: pool.name,
    });
    expectApiError(answer, 409, error);
    expect(await listRows(app, POOLS_LIST)).toEqual([
      [pool.name, "1", "0", "0"],
    ]);
  });

  it("rejects a case change or a rename after the API reads the confirmation name", async () => {
    const { api } = await openWarehouse();
    const pool = await addPool(api, "Lighting");
    const path = `${POOLS_PATH}/${pool.id}`;
    const mismatch = t("stock.pool.error.name_mismatch");
    for (const confirm_identifier of ["lighting", " Lighting "]) {
      expectApiError(
        await api.del(path, { confirm_identifier }),
        422,
        mismatch,
      );
    }
    const reads = makeCounter();
    const name = "Lamps";
    using _rename = aroundDbRead(
      (sql) =>
        sql.startsWith("SELECT") &&
        sql.includes("stock_pools") &&
        reads.next() === 0,
      async (read) => {
        const stale = await read();
        expect((await api.put(path, { name })).status).toBe(200);
        return stale;
      },
    );
    expectApiError(
      await api.del(path, { confirm_identifier: pool.name }),
      422,
      mismatch,
    );
    expect(await api.get(path)).toEqual({
      body: { pool: { id: pool.id, name } },
      status: 200,
    });
  });

  it("answers not found if the pool goes before the write transaction", async () => {
    const { api } = await openWarehouse();
    for (const method of ["PUT", "DELETE"]) {
      const { id, name } = await addPool(api, method);
      using _delete = writeBeforeTransaction(
        sql`DELETE FROM stock_pools WHERE id = ${id}`,
      );
      const path = `${POOLS_PATH}/${id}`;
      const answer =
        method === "PUT"
          ? await api.put(path, { name: "Too late" })
          : await api.del(path, { confirm_identifier: name });
      expect(refusalOf(answer)).toEqual(notFound);
    }
  });

  it("serialises competing creates and deletes and logs a single deletion", async () => {
    const { api, app } = await openWarehouse();
    const created = await raced(
      ["Tents", " tents "].map((name) => api.post(POOLS_PATH, { name })),
    );
    expect(created).toEqual([
      [201, null],
      [409, t("stock.pool.error.name_taken")],
    ]);
    const [pool] = await listedPools(api);
    const drop = () =>
      api.del(`${POOLS_PATH}/${pool!.id}`, { confirm_identifier: pool!.name });
    expect(await raced([drop(), drop()])).toEqual([[200, null], notFound]);
    expect(await listedPools(api)).toEqual([]);
    const activity = (await activityLogEntries(app)).filter((line) =>
      line.startsWith("Stock pool '"),
    );
    expect(activity).toEqual([
      `Stock pool '${pool!.name}' deleted`,
      `Stock pool '${pool!.name}' created`,
    ]);
  });

  it("limits each API write to its guarded transaction and activity line", async () => {
    const { api } = await openWarehouse();
    const measured = async (
      write: () => Promise<Answer>,
      statements: number,
    ) => {
      const { calls, result } = await measureWarmRequest(
        () => api.get(POOLS_PATH),
        () => writeCost(write),
      );
      expect(result.statements).toBe(statements);
      expect(calls).toBeLessThanOrEqual(12);
      return result.answer;
    };
    const created = await measured(
      () => api.post(POOLS_PATH, { name: "Stage" }),
      2,
    );
    const [pool] = await listedPools(api);
    expect(created).toEqual({ body: { pool }, status: 201 });
    const path = `${POOLS_PATH}/${pool!.id}`;
    const name = "STAGE";
    expect(await measured(() => api.put(path, { name }), 2)).toEqual({
      body: { pool: { id: pool!.id, name } },
      status: 200,
    });
    expect(
      await measured(() => api.del(path, { confirm_identifier: name }), 4),
    ).toEqual({
      body: { status: "ok" },
      status: 200,
    });
  });
});
