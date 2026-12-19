import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { sql } from "#db/sql.ts";
import { hire, SAT } from "#test/blackbox/stock/allocations/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  appliedMigrationIds,
  indexExists,
  runUpgradeFromRelease,
  tableExists,
} from "#test-utils/migrations.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";

const ID = "2026-12-20_named_stock_holds";
const upgrade = () =>
  runUpgradeFromRelease(
    "Allow service events without linked listings. Add attendees.service_date and rebuild service_costs so listing_id accepts NULL.",
    ID,
  );

const holds = async () =>
  (await rawDbClient().execute("SELECT id FROM stock_holds")).rows;

describeWithEnv("db > migrations > named stock holds", { db: true }, () => {
  it("adds an empty hold calendar with an index for retry keys", async () => {
    await runWrite(sql`DROP TABLE stock_holds`);
    await upgrade();
    await upgrade();
    expect(await holds()).toEqual([]);
    expect(await indexExists("idx_stock_holds_item_days")).toBe(true);
    expect(await indexExists("idx_stock_holds_open")).toBe(true);
    expect(await indexExists("idx_stock_holds_idempotency")).toBe(true);
  });

  it("stops before cutover until staff resolve a manual reservation", async () => {
    using _clock = new FakeTime("2026-12-16T10:00:00Z");
    const room = await hire("Legacy hold");
    const cable = await room.bulk("UNNAMED", 5);
    const cancelled = await room.book("Cancelled order", SAT);
    await room.move(await room.reserve(cancelled, cable, 2), "cancel");
    await runWrite(
      sql`UPDATE stock_items SET status = 'reserved' WHERE id = ${cable.id}`,
    );
    await runWrite(sql`DROP TABLE stock_holds`);
    await expect(upgrade()).rejects.toThrow(`stock item ${cable.id}`);
    expect(await appliedMigrationIds()).not.toContain(ID);
    expect(await tableExists("stock_holds")).toBe(false);
    const unresolved = await rawDbClient().execute(
      "SELECT status FROM stock_items",
    );
    expect(unresolved.rows).toEqual([{ status: "reserved" }]);

    await runWrite(
      sql`UPDATE stock_items SET status = 'available' WHERE id = ${cable.id}`,
    );
    await upgrade();
    expect(await holds()).toEqual([]);
  });

  it("keeps a future order reservation without a second claim", async () => {
    using _clock = new FakeTime("2026-12-16T10:00:00Z");
    const room = await hire("Future order");
    const speaker = await room.unit("SPEAKER");
    const order = await room.book("Future customer", SAT);
    const allocation = await room.reserve(order, speaker);
    await runWrite(sql`DROP TABLE stock_holds`);
    await upgrade();
    expect(await holds()).toEqual([]);
    expect((await room.current(speaker)).status).toBe("reserved");
    expect(await room.list()).toEqual([allocation]);
  });
});
