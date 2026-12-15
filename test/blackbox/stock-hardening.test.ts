/** Black-box regression tests for stock supply, capacity, replay, and duration hardening. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import { WarehouseInspectResponseSchema } from "#shared/admin-api-stock.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { StockAllocationConflictSchema } from "#shared/stock/allocation-wire.ts";
import { StockForecastResponseSchema } from "#shared/stock/forecast-wire.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { addBulkItem, LIST, PATH } from "#test/blackbox/stock/items.ts";
import * as stockLocations from "#test/blackbox/stock/locations.ts";
import {
  ALLOC_TRANSITION_HTML,
  addPool,
  hire,
  linkItemListing,
  linkPoolListing,
  SAT,
  SUN,
  today,
  wireAnswer,
} from "#test/blackbox/stock-allocations.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withSetting } from "#test-utils/settings.ts";

const FORECAST_API = "/api/admin/warehouse/forecast";
const FORECAST_PAGE = "/admin/stock/forecast";
const INSPECT_API = "/api/admin/warehouse/inspect";

describeWithEnv("blackbox > stock hardening", { db: true }, () => {
  it("conserves pooled supply, subtracts checked-out bulk on hand, and isolates forecast dates", async () => {
    const room = await hire("Pool Hire");
    const { api, app, bin, daily } = room;
    const from = today();
    const tomorrow = addDays(from, 1);

    // P1.1: physical supply is conserved when one item belongs to a pool AND is linked directly.
    const pool = await addPool(api, "Speakers");
    const spkA = await room.unit("SPK-A", {
      name: "Speaker A",
      pool_id: pool.id,
    });
    await room.unit("SPK-B", { name: "Speaker B", pool_id: pool.id });
    const directShow = await addListing(api, {
      date: `${tomorrow}T12:00:00.000Z`,
      max_attendees: 5,
      name: "Direct Show",
    });
    await linkItemListing(api, spkA.id, directShow.id, 1);
    await linkPoolListing(api, pool.id, daily.id, 2);
    await room.book("Direct Guest", directShow);
    await room.book("Pool Guest", tomorrow);

    // P1.4: bulk checkout subtracts checked-out units from bin capacity and scanner audit.
    const cables = await addBulkItem(room, {
      quantity: 5,
      sku: "CBL-W",
      weight_g: 200,
    });
    await room.checkOut(await room.book("Today Bulk", from), cables, 3);
    await room.reserve(
      await room.book("Future Bulk", addDays(tomorrow, 1)),
      cables,
      2,
    );

    const locBody = wireAnswer(
      await api.get(`${stockLocations.PATH}/${bin.id}`),
      v.object({ location: stockLocations.Row }),
    );
    expect(locBody.location.capacity.weight_g.used).toBe(400);

    const inspected = wireAnswer(
      await api.get(`${INSPECT_API}?kind=stock_location&id=${bin.id}`),
      WarehouseInspectResponseSchema,
    );
    const locInspect = v.parse(
      v.looseObject({
        capacity: v.object({ weight_g: v.looseObject({ used: v.number() }) }),
        expected_items: v.array(
          v.looseObject({ quantity: v.number(), sku: v.string() }),
        ),
        kind: v.literal("stock_location"),
      }),
      inspected,
    );
    expect(locInspect.capacity.weight_g.used).toBe(400);
    const auditedBulk = requireValue(
      locInspect.expected_items.find((item) => item.sku === "CBL-W"),
      "Expected CBL-W in bin audit",
    );
    expect(auditedBulk.quantity).toBe(2);

    // P2.3: undated booking with out-of-service item surfaces in undated_alerts and HTML.
    const oos = await room.unit("OOS-U1", { name: "Damaged Amp" });
    await room.reserve(await room.book("Undated OOS", room.listing), oos);
    await room.itemEvent(oos, "start_maintenance");

    // Perf.1: out-of-range and undated standard listings stay excluded from dated forecast rows.
    const histItem = await room.unit("HIST-1", { name: "Old Gear" });
    const inRangeItem = await room.unit("INRANGE-1", { name: "Range Gear" });
    const pastShow = await addListing(api, {
      date: "2025-01-10T12:00:00.000Z",
      max_attendees: 5,
      name: "Past Show",
    });
    const undatedShow = await addListing(api, {
      max_attendees: 5,
      name: "Undated Show",
    });
    const inRangeShow = await addListing(api, {
      date: `${tomorrow}T15:00:00.000Z`,
      max_attendees: 5,
      name: "In Range Show",
    });
    await linkItemListing(api, histItem.id, pastShow.id, 1);
    await linkItemListing(api, histItem.id, undatedShow.id, 1);
    await linkItemListing(api, inRangeItem.id, inRangeShow.id, 1);
    await room.book("Past Guest", pastShow);
    await room.book("Undated Guest", undatedShow);
    await room.book("Range Guest", inRangeShow);

    const range = `?from=${from}&to=${tomorrow}`;
    const fc = wireAnswer(
      await api.get(FORECAST_API + range),
      StockForecastResponseSchema,
    );
    const dayTwo = requireValue(fc.days[1], "Expected second forecast day");
    const directRow = dayTwo.resources.find(
      (row) => row.kind === "item" && row.id === spkA.id,
    );
    const poolRow = dayTwo.resources.find(
      (row) => row.kind === "pool" && row.id === pool.id,
    );
    expect(directRow).toMatchObject({ shortage: 0, usable_supply: 1 });
    expect(poolRow).toMatchObject({ shortage: 1, usable_supply: 1 });
    expect(dayTwo.resources.some((row) => row.id === inRangeItem.id)).toBe(
      true,
    );
    expect(
      fc.days.some((d) => d.resources.some((row) => row.id === histItem.id)),
    ).toBe(false);
    expect(fc.undated_alerts).toEqual([
      {
        attendee_id: expect.any(Number),
        attendee_name: "Undated OOS",
        kind: "out_of_service_assigned",
        listing_attendee_id: expect.any(Number),
        sku: "OOS-U1",
        stock_item_id: oos.id,
      },
    ]);
    expect(fc.alert_count).toBeGreaterThanOrEqual(1);
    const forecastHtml = (await app.get(FORECAST_PAGE + range)).html;
    expectIncludesAll(forecastHtml, [
      t("stock.forecast.undated_note", { count: 1 }),
      t("stock.forecast.alert.out_of_service", {
        customer: "Undated OOS",
        sku: "OOS-U1",
      }),
    ]);

    // Design.4: transitive kit quantity product above 1,000,000 is refused with 400.
    const kitA = await room.unit("KIT-A");
    const kitB = await room.bulk("KIT-B", 2000);
    const kitC = await room.bulk("KIT-C", 2000);
    expect(
      (
        await api.post(`${PATH}/${kitB.id}/accessories`, {
          accessory_item_id: kitC.id,
          quantity_required: 1001,
          required_in_kit: true,
        })
      ).status,
    ).toBe(201);
    const overflow = await api.post(`${PATH}/${kitA.id}/accessories`, {
      accessory_item_id: kitB.id,
      quantity_required: 1000,
      required_in_kit: true,
    });
    expect(overflow).toEqual({
      body: { error: t("stock.item.error.kit_quantity_overflow") },
      status: 400,
    });
  });

  it("recomputes duration atomically, enforces initial_status replay, formats local dates, and logs each booking", async () => {
    const room = await hire("Duration Hire");
    const { api, app, daily } = room;
    const item = await room.unit("DUR-01");
    const alice = await room.book("Alice Dur", SAT);
    const bob = await room.book("Bob Dur", SUN);

    // P1.2: blocked duration edit leaves existing end_at intact; allowed edit stretches it atomically.
    const hold = await room.reserve(alice, item);
    expect(
      (await api.put(`/api/admin/listings/${daily.id}`, { duration_days: 3 }))
        .status,
    ).toBe(400);
    const bobSun = await room.reserve(bob, item);
    await room.move(hold, "cancel");
    await room.move(bobSun, "cancel");
    expect(
      (await api.put(`/api/admin/listings/${daily.id}`, { duration_days: 3 }))
        .status,
    ).toBe(200);
    await room.reserve(alice, item);
    const stretchedConflict = wireAnswer(
      await room.request(bob, item, { status: "reserved" }),
      StockAllocationConflictSchema,
      409,
    );
    expect(stretchedConflict).toMatchObject({
      code: "date_conflict",
      conflict_day: SUN,
    });

    // Replay.1: idempotency key checks initial_status even after reserved -> checked_out.
    const rep = await room.unit("REP-01");
    const created = await room.create(bob, rep, {
      idempotency_key: "replay-init-key",
      status: "reserved",
    });
    const moved = await room.move(created.allocation, "check_out");
    const conflict = wireAnswer(
      await room.request(bob, rep, {
        idempotency_key: "replay-init-key",
        status: "checked_out",
      }),
      StockAllocationConflictSchema,
      409,
    );
    expect(conflict.code).toBe("idempotency_conflict");
    expect(
      await room.create(
        bob,
        rep,
        { idempotency_key: "replay-init-key", status: "reserved" },
        true,
      ),
    ).toEqual({
      accessory_allocations: [],
      allocation: moved.allocation,
      replayed: true,
    });

    // Design.2: undated booking date_conflict omits conflict_day and passes strict conflict schema.
    const und = await room.unit("UND-01");
    const undA = await room.book("Undated A", room.listing);
    const undB = await room.book("Undated B", room.listing);
    await room.reserve(undA, und);
    const undConflict = wireAnswer(
      await room.request(undB, und, { status: "reserved" }),
      StockAllocationConflictSchema,
      409,
    );
    expect(undConflict).toEqual({
      code: "date_conflict",
      error: t("stock.allocation.error.date_conflict"),
    });

    // P2.4: standard listing timestamp renders as a site-timezone long date (BST +1 -> 14 June).
    const tzShow = await addListing(api, {
      date: "2026-06-13T23:30:00.000Z",
      max_attendees: 5,
      name: "Midnight Set",
    });
    const tzItem = await room.unit("TZ-01");
    const tzCustomer = await room.book("London Guest", tzShow);
    await room.reserve(tzCustomer, tzItem);
    await withSetting({ timezone: "Europe/London" }, async () => {
      for (const url of [`${LIST}/${tzItem.id}`, `${tzCustomer.path}/stock`]) {
        const html = (await app.get(url)).html;
        expect(html).toContain("Sunday 14 June 2026");
        expect(html).not.toContain("2026-06-13T23:30");
      }
    });

    // P2.9: multi-booking bulk transition logs one activity entry per distinct booking.
    const bulkA = await room.unit("LOG-01");
    const bulkB = await room.unit("LOG-02");
    const rowA = await room.reserve(undA, bulkA);
    const rowB = await room.reserve(undB, bulkB);
    const itemPage = await app.get(`${LIST}/${bulkA.id}`);
    const bulkDone = await app.submitPage(itemPage, ALLOC_TRANSITION_HTML, {
      allocationId: null,
      event: "check_out",
      revision: null,
      target: [`${rowA.id}:${rowA.revision}`, `${rowB.id}:${rowB.revision}`],
    });
    expect(bulkDone.status).toBe(302);
    const logA = await getAttendeeActivityLog(undA.attendeeId);
    const logB = await getAttendeeActivityLog(undB.attendeeId);
    expect(
      logA.some((entry) => entry.message === "Stock allocation check_out (1)"),
    ).toBe(true);
    expect(
      logB.some((entry) => entry.message === "Stock allocation check_out (1)"),
    ).toBe(true);
  });
});
