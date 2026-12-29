import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { schemaAnomaliesPart } from "#db/schema-anomaly-scan.ts";
import { sql } from "#db/sql.ts";
import type { SchemaAnomalyKey } from "#shared/schema-atlas/types.ts";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { addPool, linkPoolListing } from "#test/blackbox/stock/pools.ts";
import { unitBooking } from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { plantSumupRecoveryRow } from "#test-utils/sumup.ts";

const scanSchemaAnomalies = () => readTestPart(schemaAnomaliesPart());

/** The case name, the rule its scan must report, and the planted row. The
 *  anomaly names the row it came from, so the rule plus the row give the
 *  whole expectation. */
type ScanCase = [
  title: string,
  /** The rule the planted row breaks. A `null` rule expects a clean scan. */
  brokenRule: SchemaAnomalyKey | null,
  /** The planted recovery row: checkout id, state word, check time. */
  row: [id: string, state: string, nextCheckAt: string | null],
  /** The row's checkout id was never written back, so it reads as empty. */
  checkoutIdCleared?: boolean,
];

/** Each planted row and the rule its scan must report for it. A row whose
 *  state word and checkout id agree is reported for its check time. A
 *  matching pair reports nothing. */
const scanCases: ScanCase[] = [
  [
    "reports a SumUp recovery state the machine does not know",
    "sumup_unknown_state",
    ["co_scan_unknown", "abandoned", null],
  ],
  [
    "reports a staged SumUp row that has a checkout id",
    "sumup_checkout_id_mismatch",
    ["co_scan_staged", "staged", null],
  ],
  [
    "reports a live SumUp row that has no checkout id",
    "sumup_checkout_id_mismatch",
    ["co_scan_missing", "waiting", null],
    true,
  ],
  [
    "reports a checkable SumUp row that has no check time",
    "sumup_check_time_mismatch",
    ["co_scan_no_clock", "waiting", null],
  ],
  [
    "reports a checkable SumUp row with an invalid check time",
    "sumup_check_time_mismatch",
    ["co_scan_bad_clock", "waiting", "not-a-date"],
  ],
  [
    "reports a checkable SumUp row with an invalid calendar date",
    "sumup_check_time_mismatch",
    ["co_scan_bad_date", "waiting", "2026-02-30T00:00:00.000Z"],
  ],
  [
    "reports a closed SumUp row that still has a check time",
    "sumup_check_time_mismatch",
    ["co_scan_closed_clock", "finished", "2999-01-01T00:00:00.000Z"],
  ],
  [
    "accepts the SumUp state that has no checkout id",
    null,
    ["", "staged", null],
  ],
  [
    "accepts a SumUp state with its checkout id",
    null,
    ["co_scan_waiting", "waiting", "2999-01-01T00:00:00.000Z"],
  ],
];

const reservationFixture = (attendee: number, item: number) => {
  const plant = (
    id: number,
    first: string | null,
    last: string | null,
    quantity = 1,
  ) =>
    execute(sql`INSERT INTO stock_allocations
      (id, created, updated_at, stock_item_id, item_revision, listing_attendee_id, first_day, last_day, quantity)
      SELECT ${id}, '2099-01-01', '2099-01-01', ${item}, ${id}, id, ${first}, ${last}, ${quantity}
      FROM listing_attendees WHERE attendee_id = ${attendee}`);
  const expectAnomalies = async (...ids: number[]) => {
    expect((await scanSchemaAnomalies()).anomalies).toEqual(
      ids.map((id) => ({
        key: "stock_allocation_invalid",
        recordId: `stock_allocation:${id}`,
      })),
    );
  };
  return { expectAnomalies, plant };
};

describeWithEnv("schema anomaly scan", { db: true }, () => {
  it("finds nothing on a clean database", async () => {
    expect(await scanSchemaAnomalies()).toEqual({
      anomalies: [],
      incomplete: [],
    });
  });

  for (const [title, brokenRule, row, checkoutIdCleared] of scanCases) {
    it(title, async () => {
      await plantSumupRecoveryRow(...row);
      if (checkoutIdCleared === true) {
        await execute(
          sql`UPDATE sumup_checkouts SET sumup_id = '' WHERE reference_index = ${`idx_${row[0]}`}`,
        );
      }

      expect((await scanSchemaAnomalies()).anomalies).toEqual(
        brokenRule === null
          ? []
          : [{ key: brokenRule, recordId: `idx_${row[0]}`, state: row[1] }],
      );
    });
  }

  it("reports a missing pool and a missing listing with their own link ids", async () => {
    const { api, listing } = await stockRoom();
    const pool = await addPool(api, "Tent poles");
    const link = await linkPoolListing(api, pool.id, listing.id);
    expect(link.status).toBe(201);
    expect((await scanSchemaAnomalies()).anomalies).toEqual([]);

    await execute(sql`INSERT INTO stock_pool_listings (pool_id, listing_id)
      VALUES (${pool.id}, 999), (888, ${listing.id})`);
    expect((await scanSchemaAnomalies()).anomalies).toEqual([
      {
        key: "stock_dangling_link",
        recordId: `stock_pool_listing:${pool.id}->999`,
      },
      {
        key: "stock_dangling_link",
        recordId: `stock_pool_listing:888->${listing.id}`,
      },
    ]);
  });

  it("reports missing reservation records, conflicts and items that cannot supply the booking", async () => {
    const { api, id: attendee, unit: item } = await unitBooking();
    await placeHold(api, item, "Private hold", "2099-01-01");
    const { expectAnomalies, plant } = reservationFixture(attendee, item.id);
    await plant(1, "2099-02-01", "2099-02-02");
    await plant(2, "2099-02-03", "2099-02-03");
    await expectAnomalies();
    await plant(5, "2099-01-01", "2099-01-01");
    await expectAnomalies(5);
    await execute(
      sql`UPDATE stock_allocations SET status = 'cancelled' WHERE id = 5`,
    );
    await plant(6, "2000-01-01", "2000-01-02");
    await plant(3, "2099-02-02", "2099-02-02");
    await expectAnomalies(1, 3);
    await execute(
      sql`UPDATE stock_allocations SET status = 'cancelled' WHERE id = 3`,
    );
    await expectAnomalies();
    await plant(4, null, null);
    await expectAnomalies(1, 2, 4);
    await execute(
      sql`UPDATE stock_allocations SET listing_attendee_id = 999 WHERE id = 3`,
    );
    await execute(
      sql`UPDATE stock_allocations SET stock_item_id = 999 WHERE id = 4`,
    );
    await expectAnomalies(3, 4);
    await execute(
      sql`UPDATE stock_items SET status = 'checked_out' WHERE id = ${item.id}`,
    );
    await expectAnomalies(1, 2, 3, 4, 6);
    await execute(
      sql`UPDATE stock_items SET status = 'damaged' WHERE id = ${item.id}`,
    );
    await expectAnomalies(3, 4);
    await execute(
      sql`DELETE FROM stock_item_listings WHERE stock_item_id = ${item.id}`,
    );
    await expectAnomalies(3, 4);
  });

  it("reports only reservations that exceed the batch on a shared day", async () => {
    const room = await unitBooking();
    const item = await addBulkItem(room, { quantity: 12 });
    await placeHold(room.api, item, "Private hold", "2099-01-01", 4);
    const { expectAnomalies, plant } = reservationFixture(room.id, item.id);
    await plant(1, null, null, 8);
    await plant(2, "2099-01-02", "2099-01-02", 4);
    await plant(3, "2099-01-03", "2099-01-03", 4);
    await expectAnomalies();
    await execute(sql`UPDATE stock_allocations SET quantity = 5 WHERE id = 3`);
    await expectAnomalies(1, 3);
    await execute(
      sql`UPDATE stock_allocations SET status = 'cancelled' WHERE id > 1`,
    );
    await execute(sql`UPDATE stock_allocations SET quantity = 9 WHERE id = 1`);
    await expectAnomalies(1);
    await execute(
      sql`UPDATE stock_allocations SET status = 'cancelled' WHERE id = 1`,
    );
    await plant(4, "2099-02-01", "2099-02-01", 13);
    await expectAnomalies(4);
    await execute(
      sql`UPDATE stock_allocations SET status = 'lost', quantity = 3 WHERE id = 4`,
    );
    await execute(
      sql`UPDATE stock_items SET quantity = 9 WHERE id = ${item.id}`,
    );
    await plant(5, "2099-02-01", "2099-02-01", 12);
    await expectAnomalies();
    await execute(sql`UPDATE stock_allocations SET quantity = 13 WHERE id = 5`);
    await expectAnomalies(5);
    await execute(sql`UPDATE stock_allocations SET quantity = 10 WHERE id = 5`);
    await plant(6, "2099-02-01", "2099-02-01", 2);
    await execute(
      sql`UPDATE stock_allocations SET status = 'checked_out' WHERE id = 6`,
    );
    await expectAnomalies();
    await execute(sql`UPDATE stock_allocations SET quantity = 10 WHERE id = 6`);
    await expectAnomalies(5, 6);
  });

  it("reports every impossible warehouse state and passes clean warehouse rows", async () => {
    const room = await stockRoom();
    const site = await addLocation(room.api, ["site", "WH1"]);
    const shelf = await addLocation(room.api, ["shelf", "S1", "WH1"]);
    const pa = await addItem(
      room.api,
      itemBody(room, { location_id: shelf.id, sku: "PA-1" }),
    );
    const pool = await addPool(room.api, "Sound equipment");
    const cables = await addItem(room.api, {
      item_kind: "accessory",
      location_id: shelf.id,
      name: "Cables",
      pool_id: pool.id,
      quantity: 10,
      sku: "CBL-1",
      tracking_mode: "bulk",
    });
    expect(
      (
        await room.api.post(`/api/admin/stock-items/${pa.id}/accessories`, {
          accessory_item_id: cables.id,
          quantity_required: 2,
        })
      ).status,
    ).toBe(201);
    expect(await scanSchemaAnomalies()).toEqual({
      anomalies: [],
      incomplete: [],
    });

    const orphanLoc = await addLocation(room.api, ["bin", "ORPHAN"]);
    const retiredSite = await addLocation(room.api, ["site", "RET"]);
    const inRetired = await addItem(
      room.api,
      itemBody(room, { location_id: retiredSite.id, sku: "IN-RET" }),
    );
    const missingLocItem = await addItem(
      room.api,
      itemBody(room, { location_id: shelf.id, sku: "NO-LOC" }),
    );
    const retiredLinked = await addItem(
      room.api,
      itemBody(room, { location_id: shelf.id, sku: "RET-LINK" }),
    );

    await execute(
      sql`UPDATE stock_locations SET parent_id = 999 WHERE id = ${orphanLoc.id}`,
    );
    await execute(
      sql`UPDATE stock_locations SET status = 'retired' WHERE id = ${retiredSite.id}`,
    );
    await execute(sql`DELETE FROM stock_pools WHERE id = ${pool.id}`);
    await execute(
      sql`UPDATE stock_items SET location_id = 888 WHERE id = ${missingLocItem.id}`,
    );
    await execute(
      sql`UPDATE stock_items SET status = 'retired' WHERE id = ${retiredLinked.id}`,
    );
    await execute(
      sql`INSERT INTO stock_item_accessories (parent_item_id, accessory_item_id, quantity_required)
          VALUES (${cables.id}, ${pa.id}, 1),
                 (${retiredLinked.id}, ${cables.id}, 1),
                 (${cables.id}, ${inRetired.id}, 3),
                 (777, ${cables.id}, 1)`,
    );
    await execute(
      sql`INSERT INTO stock_item_listings (stock_item_id, listing_id, quantity_required)
          VALUES (${retiredLinked.id}, 555, 1),
                 (${pa.id}, 555, 2)`,
    );
    await execute(
      sql`UPDATE stock_locations SET scan_token_index = '' WHERE id = ${orphanLoc.id}`,
    );
    await execute(
      sql`UPDATE stock_items SET scan_token_index = '' WHERE id = ${missingLocItem.id}`,
    );

    expect((await scanSchemaAnomalies()).anomalies).toEqual([
      {
        key: "stock_location_invalid_parent",
        recordId: `stock_location:${orphanLoc.id}`,
      },
      {
        key: "stock_location_retired_non_empty",
        recordId: `stock_location:${retiredSite.id}`,
        state: "retired",
      },
      {
        key: "stock_item_missing_location",
        recordId: `stock_item:${missingLocItem.id}`,
      },
      {
        key: "stock_item_missing_pool",
        recordId: `stock_item:${cables.id}`,
      },
      {
        key: "stock_item_retired_with_links",
        recordId: `stock_item:${retiredLinked.id}`,
        state: "retired",
      },
      {
        key: "stock_accessory_cycle",
        recordId: `stock_accessory:${pa.id}->${cables.id}`,
      },
      {
        key: "stock_accessory_cycle",
        recordId: `stock_accessory:${cables.id}->${pa.id}`,
      },
      { key: "stock_unit_link_quantity", recordId: `stock_item:${pa.id}` },
      {
        key: "stock_unit_link_quantity",
        recordId: `stock_item:${inRetired.id}`,
      },
      {
        key: "stock_dangling_link",
        recordId: `stock_accessory:777->${cables.id}`,
      },
      {
        key: "stock_dangling_link",
        recordId: `stock_listing:${pa.id}->555`,
      },
      {
        key: "stock_dangling_link",
        recordId: `stock_listing:${retiredLinked.id}->555`,
      },
      {
        key: "stock_missing_scan_token",
        recordId: `stock_location:${orphanLoc.id}`,
      },
      {
        key: "stock_missing_scan_token",
        recordId: `stock_item:${missingLocItem.id}`,
      },
    ]);
    await plantSumupRecoveryRow("co_unknown", "abandoned", null);
    await plantSumupRecoveryRow("co_owed", "owed", "2999-01-01T00:00:00.000Z");
    await checkAdminPage(room.app)(
      "/admin/schema",
      2,
      `stock_location:${orphanLoc.id}`,
      `stock_item:${cables.id}`,
      `stock_accessory:${pa.id}-&gt;${cables.id}`,
      `stock_item:${retiredLinked.id}`,
      "<code>idx_co_unknown</code>",
      "1 checkout needs an answer.",
      "<code>idx_co_owed</code>",
    );
    // Keep site referenced to avoid unused variable warning.
    expect(site.id).toBeGreaterThan(0);
  });
});
