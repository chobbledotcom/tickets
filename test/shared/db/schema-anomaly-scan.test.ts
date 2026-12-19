import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { scanSchemaAnomalies } from "#db/schema-anomaly-scan.ts";
import { sql } from "#db/sql.ts";
import type { SchemaAnomalyKey } from "#shared/schema-atlas/types.ts";
import {
  allocations,
  hire,
  linkPoolListing,
  SAT,
  SUN,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { addPool } from "#test/blackbox/stock/pools.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { plantSumupRecoveryRow } from "#test-utils/sumup.ts";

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
        key: "stock_accessory_cycle",
        recordId: `stock_accessory:${pa.id}->${cables.id}`,
      },
      {
        key: "stock_accessory_cycle",
        recordId: `stock_accessory:${cables.id}->${pa.id}`,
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
      { key: "stock_unit_link_quantity", recordId: `stock_item:${pa.id}` },
      {
        key: "stock_unit_link_quantity",
        recordId: `stock_item:${inRetired.id}`,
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
    // Verify /admin/schema renders the live check messages cleanly.
    const schemaHtml = (await room.app.get("/admin/schema")).html;
    expect(schemaHtml).toContain(`stock_location:${orphanLoc.id}`);
    expect(schemaHtml).toContain(`stock_item:${cables.id}`);
    expect(schemaHtml).toContain(`stock_accessory:${pa.id}-&gt;${cables.id}`);
    expect(schemaHtml).toContain(`stock_item:${retiredLinked.id}`);
    // Keep site referenced to avoid unused variable warning.
    expect(site.id).toBeGreaterThan(0);
  });

  it("reports every impossible stock pool and allocation state and passes clean rows", async () => {
    const room = await stockRoom();
    const pool = await addPool(room.api, "Tents");
    const unit = await addItem(
      room.api,
      itemBody(room, { pool_id: pool.id, sku: "UNIT-1" }),
    );
    const bulk = await addBulkItem(room, {
      name: "Straps",
      quantity: 2,
      sku: "STRAP-1",
    });
    expect(
      (await linkPoolListing(room.api, pool.id, room.listing.id)).status,
    ).toBe(201);
    const att = await execute(
      sql`INSERT INTO attendees (created, kind, pii_blob) VALUES ('2026-12-19T10:00:00Z', 'attendee', '')`,
    );
    const line = await execute(
      sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity) VALUES (${room.listing.id}, ${Number(att.lastInsertRowid)}, 1)`,
    );
    const lineId = Number(line.lastInsertRowid);
    await allocations(room.api).reserve({ listingAttendeeId: lineId }, unit);
    expect(await scanSchemaAnomalies()).toEqual({
      anomalies: [],
      incomplete: [],
    });

    const badPoolItem = await addItem(
      room.api,
      itemBody(room, { sku: "BAD-POOL" }),
    );
    const retiredAllocItem = await addItem(
      room.api,
      itemBody(room, { sku: "RET-ALLOC" }),
    );
    const availReservedItem = await addItem(
      room.api,
      itemBody(room, { sku: "AVAIL-RES" }),
    );
    await execute(
      sql`UPDATE stock_items SET pool_id = 999 WHERE id = ${badPoolItem.id}`,
    );
    await execute(
      sql`INSERT INTO stock_pool_listings (pool_id, listing_id, quantity_required)
          VALUES (${pool.id}, 666, 1)`,
    );
    await execute(
      sql`UPDATE stock_items SET status = 'retired' WHERE id = ${retiredAllocItem.id}`,
    );
    await execute(
      sql`UPDATE stock_items SET status = 'missing' WHERE id = ${bulk.id}`,
    );
    const badItemAlloc = await execute(
      sql`INSERT INTO stock_allocations (listing_attendee_id, stock_item_id, quantity, status, created, updated_at)
          VALUES (${lineId}, 777, 1, 'reserved', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z')`,
    );
    const badLineAlloc = await execute(
      sql`INSERT INTO stock_allocations (listing_attendee_id, stock_item_id, quantity, status, created, updated_at)
          VALUES (888, ${unit.id}, 1, 'returned', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z')`,
    );
    await execute(
      sql`INSERT INTO stock_allocations (listing_attendee_id, stock_item_id, quantity, status, created, updated_at)
          VALUES (${lineId}, ${retiredAllocItem.id}, 1, 'reserved', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z'),
                 (${lineId}, ${availReservedItem.id}, 1, 'reserved', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z'),
                 (${lineId}, ${unit.id}, 1, 'checked_out', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z'),
                 (${lineId}, ${bulk.id}, 3, 'checked_out', '2026-12-19T10:00:00Z', '2026-12-19T10:00:00Z')`,
    );

    expect((await scanSchemaAnomalies()).anomalies).toEqual([
      {
        key: "stock_dangling_link",
        recordId: `stock_pool_listing:${pool.id}->666`,
      },
      {
        key: "stock_allocation_dangling_ref",
        recordId: `stock_allocation:${Number(badItemAlloc.lastInsertRowid)}`,
        state: "reserved",
      },
      {
        key: "stock_allocation_dangling_ref",
        recordId: `stock_allocation:${Number(badLineAlloc.lastInsertRowid)}`,
        state: "returned",
      },
      {
        key: "stock_item_missing_pool",
        recordId: `stock_item:${badPoolItem.id}`,
      },
      {
        key: "stock_allocation_over_checked_out",
        recordId: `stock_item:${bulk.id}`,
        state: "missing",
      },
      {
        key: "stock_allocation_status_mismatch",
        recordId: `stock_item:${unit.id}`,
        state: "reserved",
      },
      {
        key: "stock_allocation_status_mismatch",
        recordId: `stock_item:${bulk.id}`,
        state: "missing",
      },
      {
        key: "stock_allocation_status_mismatch",
        recordId: `stock_item:${retiredAllocItem.id}`,
        state: "retired",
      },
      {
        key: "stock_allocation_status_mismatch",
        recordId: `stock_item:${availReservedItem.id}`,
        state: "available",
      },
      {
        key: "stock_allocation_overlap",
        recordId: `stock_item:${unit.id}`,
      },
    ]);
    const schemaHtml = (await room.app.get("/admin/schema")).html;
    expect(schemaHtml).toContain(`stock_item:${badPoolItem.id}`);
    expect(schemaHtml).toContain(`stock_pool_listing:${pool.id}-&gt;666`);
    expect(schemaHtml).toContain(
      `stock_allocation:${Number(badItemAlloc.lastInsertRowid)}`,
    );
    expect(schemaHtml).toContain(`stock_item:${unit.id}`);
    // A dangling pool-listing link whose listing vanished can still be detached.
    const detachDangling = await room.api.del(
      `/api/admin/stock-pools/${pool.id}/listings/666`,
      { confirm_identifier: "#666" },
    );
    expect(detachDangling.status).toBe(200);
    expect(
      (await scanSchemaAnomalies()).anomalies.some(
        (a) => a.recordId === `stock_pool_listing:${pool.id}->666`,
      ),
    ).toBe(false);
  });

  it("flags reserved units without active orders but accepts transfers and future reservations", async () => {
    const room = await hire("Anomaly Sound");
    const legacy = await room.unit("LEG-01");
    const cancelled = await room.unit("OLD-01");
    const transferred = await room.unit("TRN-01");
    const normal = await room.unit("NRM-01");
    const alice = await room.book("Alice", SAT);

    const previous = await room.reserve(alice, cancelled);
    await room.move(previous, "cancel");
    await execute(
      sql`UPDATE stock_items SET status = 'reserved'
          WHERE id IN (${legacy.id}, ${cancelled.id})`,
    );

    const held = await placeHold(room.api, transferred, "Alice", SAT);
    const transferRes = await room.api.post(
      "/api/admin/stock-allocations/transfer-hold",
      {
        attendee_id: alice.attendeeId,
        expected_dates: { end_day: SUN, start_day: SAT },
        expected_order_quantity: 1,
        hold_id: held.id,
        hold_revision: held.revision,
        idempotency_key: "clean-transfer-1",
        include_kit: false,
        kind: "transfer_hold",
        listing_attendee_id: alice.listingAttendeeId,
        quantity: 1,
        revision: transferred.revision,
        stock_item_id: transferred.id,
      },
    );
    expect(transferRes.status).toBe(201);
    await room.reserve(alice, normal);

    expect((await scanSchemaAnomalies()).anomalies).toEqual(
      [legacy, cancelled].map(({ id }) => ({
        key: "stock_reserved_unit_without_allocation",
        recordId: `stock_item:${id}`,
        state: "reserved",
      })),
    );
    expect((await room.app.get("/admin/schema")).html).toContain(
      "A single item is reserved but has no active order.",
    );
  });
});
