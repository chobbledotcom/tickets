/**
 * Black-box tests for Stock Pools (`/api/admin/stock-pools*`,
 * `/admin/stock/pools*`, pool-to-listing links, `stock_items.pool_id`) and
 * Future-Day Stock Forecast (`GET /api/admin/warehouse/forecast`,
 * `GET /admin/stock/forecast`).
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { todayInTz } from "#shared/timezone.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { listRows, recordForms } from "#test/blackbox/record-pages.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import {
  addDailyListing,
  addPool,
  bookAttendeeLine,
  createAllocation,
  FORECAST_API,
  FORECAST_PAGE,
  linkItemListing,
  linkPoolListing,
  listedPools,
  POOLS_LIST,
  POOLS_PATH,
} from "#test/blackbox/stock-allocations.ts";
import {
  addBulkItem,
  addItem,
  changeItem,
  itemBody,
  moveItem,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

type ForecastDay = {
  alerts: Array<{
    attendee_id: number;
    attendee_name: string;
    kind: string;
    listing_attendee_id: number;
    sku: string;
    stock_item_id: number;
  }>;
  date: string;
  resources: Array<{
    allocated: number;
    id: number;
    kind: "item" | "pool";
    name: string;
    needed: number;
    out_of_service: number;
    shortage: number;
    sku: string | null;
    spare: number;
    unassigned: number;
    usable_supply: number;
  }>;
  unassigned_bookings: Array<{
    attendee_id: number;
    attendee_name: string;
    listing_attendee_id: number;
    listing_name: string;
    unassigned_count: number;
  }>;
};

type ForecastBody = {
  days: ForecastDay[];
  from: string;
  to: string;
  undated_active_allocations: number;
};

const { add: addPoolPage } = recordForms(POOLS_LIST);

describeWithEnv(
  "blackbox > stock pools and future-day forecast",
  { db: true },
  () => {
    describe("stock pools CRUD and listing links", () => {
      it("supports API CRUD, duplicate rejection, item pool assignment, and delete guards", async () => {
        const room = await stockRoom();
        const pool = await addPool(room.api, "5m Bell Tents");
        expect(await listedPools(room.api)).toEqual([pool]);
        expect((await room.api.get(`${POOLS_PATH}/${pool.id}`)).body).toEqual({
          pool,
        });

        const dup = await room.api.post(POOLS_PATH, {
          name: " 5m bell tents ",
        });
        expect(dup.status).toBe(400);

        const renamed = await room.api.put(`${POOLS_PATH}/${pool.id}`, {
          name: "Bell Tents 5m",
        });
        expect(renamed.status).toBe(200);
        expect(renamed.body).toEqual({
          pool: { id: pool.id, name: "Bell Tents 5m" },
        });

        const badItemPool = await room.api.post("/api/admin/stock-items", {
          ...itemBody(room),
          pool_id: 999,
        });
        expect(badItemPool.status).toBe(400);

        const tent = await addItem(
          room.api,
          itemBody(room, { pool_id: pool.id, sku: "TENT-01" }),
        );
        expect(tent.pool_id).toBe(pool.id);

        expect(
          await room.api.statusOf("DELETE", `${POOLS_PATH}/${pool.id}`, {
            confirm_identifier: "Bell Tents 5m",
          }),
        ).toBe(409);

        const cleared = await changeItem(room.api, tent.id, {
          pool_id: null,
          revision: tent.revision,
        });
        expect(cleared.status).toBe(200);

        const linked = await linkPoolListing(
          room.api,
          pool.id,
          room.listing.id,
          2,
        );
        expect(linked.status).toBe(201);
        expect(
          (await linkPoolListing(room.api, pool.id, room.listing.id)).status,
        ).toBe(409);

        const listedLinks = await room.api.get(
          `${POOLS_PATH}/${pool.id}/listings`,
        );
        expect(listedLinks.status).toBe(200);
        expect(
          (
            listedLinks.body as {
              listings: Array<{ quantity_required: number }>;
            }
          ).listings[0]?.quantity_required,
        ).toBe(2);

        const updatedLink = await room.api.put(
          `${POOLS_PATH}/${pool.id}/listings/${room.listing.id}`,
          { quantity_required: 3 },
        );
        expect(updatedLink.status).toBe(200);
        expect(
          (updatedLink.body as { listing: { quantity_required: number } })
            .listing.quantity_required,
        ).toBe(3);

        const blockedListingDelete = await room.api.statusOf(
          "DELETE",
          `/api/admin/listings/${room.listing.id}`,
          { confirm_identifier: "Tent" },
        );
        expect(blockedListingDelete).toBe(400);

        expect(
          await room.api.statusOf("DELETE", `${POOLS_PATH}/${pool.id}`, {
            confirm_identifier: "Bell Tents 5m",
          }),
        ).toBe(409);

        expect(
          await room.api.statusOf(
            "DELETE",
            `${POOLS_PATH}/${pool.id}/listings/${room.listing.id}`,
            { confirm_identifier: "Wrong" },
          ),
        ).toBe(400);

        expect(
          await room.api.statusOf(
            "DELETE",
            `${POOLS_PATH}/${pool.id}/listings/${room.listing.id}`,
            { confirm_identifier: "Tent" },
          ),
        ).toBe(200);
        expect((await room.api.get(`${POOLS_PATH}/999/listings`)).status).toBe(
          404,
        );

        expect(
          await room.api.statusOf("DELETE", `${POOLS_PATH}/${pool.id}`, {
            confirm_identifier: "Bell Tents 5m",
          }),
        ).toBe(200);
        expect(await listedPools(room.api)).toEqual([]);
      });

      it("supports HTML pool pages, item/listing links, and owner-only delete", async () => {
        const room = await stockRoom();
        const created = await addPoolPage(room.app, { name: "Stage Mics" });
        expect(created.status).toBe(302);
        const [pool] = await listedPools(room.api);
        expect(pool?.name).toBe("Stage Mics");

        await addItem(
          room.api,
          itemBody(room, { pool_id: pool!.id, sku: "MIC-01" }),
        );
        const rows = await listRows(room.app, POOLS_LIST);
        expect(rows).toEqual([["Stage Mics", "1", "1", "0"]]);

        const overview = await room.app.get(`${POOLS_LIST}/${pool!.id}`);
        expectIncludesAll(overview.html, ["Stage Mics", "MIC-01", "Tent"]);

        const attach = await room.app.submitPage(
          overview,
          `${POOLS_LIST}/${pool!.id}/listings`,
          { listingId: String(room.listing.id), quantityRequired: "2" },
        );
        expect(attach.status).toBe(302);

        const listingStock = await room.app.get(
          `/admin/listing/${room.listing.id}/stock`,
        );
        expectIncludesAll(listingStock.html, ["Stage Mics", "2"]);

        const detachFromListing = await room.app.submitPage(
          listingStock,
          `${POOLS_LIST}/${pool!.id}/listings/${room.listing.id}/detach`,
          {},
        );
        expect(detachFromListing.status).toBe(302);
        expect(detachFromListing.location).toContain(
          `/admin/listing/${room.listing.id}/stock`,
        );

        const manager = createApp(inProcess, await createTestManagerSession());
        expect(
          (await manager.get(`${POOLS_LIST}/${pool!.id}/delete`)).status,
        ).toBe(403);
      });
    });

    describe("future-day stock forecast", () => {
      it("computes pool and item demand without double-counting, tracks shortages, and raises alerts", async () => {
        const room = await stockRoom();
        const today = parseDateStringOrThrow(todayInTz("UTC"), "test clock");
        const yesterday = addDays(today, -1);
        const tomorrow = addDays(today, 1);
        const dayAfter = addDays(today, 2);

        const tentPool = await addPool(room.api, "Bell Tents");
        const tent1 = await addItem(
          room.api,
          itemBody(room, { pool_id: tentPool.id, sku: "TENT-01" }),
        );
        const tent2 = await addItem(
          room.api,
          itemBody(room, {
            name: "Tent two",
            pool_id: tentPool.id,
            sku: "TENT-02",
          }),
        );
        const generator = await addItem(
          room.api,
          itemBody(room, { name: "Generator", sku: "GEN-01" }),
        );
        const cables = await addBulkItem(room, { quantity: 4, sku: "CBL-01" });

        const dailyTent = await addDailyListing(room.api, "Weekend Bell Tent");
        const datedShow = await addListing(room.api, {
          date: `${tomorrow}T18:00:00.000Z`,
          max_attendees: 10,
          name: "Evening Concert",
        });
        await linkPoolListing(room.api, tentPool.id, dailyTent.id, 1);
        await linkItemListing(room.api, cables.id, dailyTent.id, 2);
        await linkItemListing(room.api, generator.id, datedShow.id, 1);

        // Overdue yesterday booking still checked out today.
        const overdue = await bookAttendeeLine(room.api, room.app, {
          date: yesterday,
          durationDays: 1,
          listingId: dailyTent.id,
          name: "Overdue Pat",
        });
        await createAllocation(room.api, {
          listing_attendee_id: overdue.listingAttendeeId,
          status: "checked_out",
          stock_item_id: tent1.id,
        });

        // Tomorrow: two tent bookings (quantity 2 + 1 = 3 > 2 usable => shortage -1),
        // one assigned to tent2 (which enters maintenance -> out_of_service_assigned),
        // one unassigned.
        const alice = await bookAttendeeLine(room.api, room.app, {
          date: tomorrow,
          durationDays: 2,
          listingId: dailyTent.id,
          name: "Alice",
          quantity: 2,
        });
        await createAllocation(room.api, {
          listing_attendee_id: alice.listingAttendeeId,
          status: "reserved",
          stock_item_id: tent2.id,
        });
        // Assign tent2 to maintenance while reserved -> out_of_service_assigned alert
        // and usable pool supply drops from 2 to 1!
        const tent2Now = (
          await room.api.get(`/api/admin/stock-items/${tent2.id}`)
        ).body as { item: { revision: number } };
        expect(
          (
            await moveItem(
              room.api,
              tent2.id,
              "start_maintenance",
              tent2Now.item.revision,
            )
          ).status,
        ).toBe(200);

        const bob = await bookAttendeeLine(room.api, room.app, {
          date: tomorrow,
          durationDays: 1,
          listingId: dailyTent.id,
          name: "Bob",
        });

        // Dated standard listing booking on tomorrow requiring generator.
        await bookAttendeeLine(room.api, room.app, {
          listingId: datedShow.id,
          name: "Concert Crew",
        });

        // Undated standard listing with active allocation -> undated count = 1.
        const undated = await bookAttendeeLine(room.api, room.app, {
          listingId: room.listing.id,
          name: "Undated Order",
        });
        await createAllocation(room.api, {
          listing_attendee_id: undated.listingAttendeeId,
          quantity: 1,
          status: "reserved",
          stock_item_id: cables.id,
        });

        const res = await room.api.get(
          `${FORECAST_API}?from=${today}&to=${dayAfter}`,
        );
        expect(res.status).toBe(200);
        const body = res.body as ForecastBody;
        expect(body.days.map((d) => d.date)).toEqual([
          today,
          tomorrow,
          dayAfter,
        ]);
        expect(body.undated_active_allocations).toBe(1);

        const [dayToday, dayTomorrow, dayThird] = body.days;
        expect(dayToday?.alerts.map((a) => [a.kind, a.sku])).toEqual([
          ["overdue_return", "TENT-01"],
        ]);

        const tomorrowPool = dayTomorrow?.resources.find(
          (r) => r.kind === "pool" && r.id === tentPool.id,
        );
        // Tomorrow: Alice (needed 2, allocated 1) + Bob (needed 1, allocated 0) = 3 needed, usable 1 => shortage 2.
        expect(tomorrowPool).toEqual({
          allocated: 1,
          id: tentPool.id,
          kind: "pool",
          name: "Bell Tents",
          needed: 3,
          out_of_service: 1,
          shortage: 2,
          sku: null,
          spare: 0,
          unassigned: 2,
          usable_supply: 1,
        });

        const tomorrowGen = dayTomorrow?.resources.find(
          (r) => r.kind === "item" && r.id === generator.id,
        );
        expect(tomorrowGen).toEqual({
          allocated: 0,
          id: generator.id,
          kind: "item",
          name: "Generator",
          needed: 1,
          out_of_service: 0,
          shortage: 0,
          sku: "GEN-01",
          spare: 0,
          unassigned: 1,
          usable_supply: 1,
        });

        const thirdPool = dayThird?.resources.find(
          (r) => r.kind === "pool" && r.id === tentPool.id,
        );
        expect(thirdPool).toMatchObject({
          allocated: 1,
          needed: 2,
          out_of_service: 1,
          shortage: 1,
          unassigned: 1,
          usable_supply: 1,
        });

        expect(
          dayTomorrow?.unassigned_bookings.some(
            (row) => row.listing_attendee_id === bob.listingAttendeeId,
          ),
        ).toBe(true);
        expect(dayTomorrow?.alerts.map((a) => [a.kind, a.sku])).toEqual([
          ["out_of_service_assigned", "TENT-02"],
          ["overdue_return", "TENT-01"],
        ]);

        // HTML page renders the same forecast cleanly and handles range validation.
        const htmlPage = await room.app.get(
          `${FORECAST_PAGE}?from=${today}&to=${dayAfter}`,
        );
        expect(htmlPage.status).toBe(200);
        expectIncludesAll(htmlPage.html, [
          "Bell Tents",
          "GEN-01",
          "TENT-02",
          "TENT-01",
          "Bob",
        ]);

        // Default range works with no params.
        const defaultRes = await room.api.get(FORECAST_API);
        expect(defaultRes.status).toBe(200);
        expect((defaultRes.body as ForecastBody).days).toHaveLength(14);
      });

      it("rejects invalid forecast ranges and enforces warehouse feature gate", async () => {
        const room = await stockRoom();
        expect(
          (await room.api.get(`${FORECAST_API}?from=not-a-date`)).status,
        ).toBe(400);
        expect(
          (await room.api.get(`${FORECAST_API}?from=2026-12-25&to=2026-12-20`))
            .status,
        ).toBe(400);
        expect(
          (await room.api.get(`${FORECAST_API}?from=2026-01-01&to=2026-06-01`))
            .status,
        ).toBe(400);

        const badHtml = await room.app.get(
          `${FORECAST_PAGE}?from=2026-12-25&to=2026-12-20`,
        );
        expect(badHtml.status).toBe(400);
        expect(badHtml.html).toContain(
          t("stock.forecast.error.range_inverted"),
        );
      });

      it("enforces warehouse feature gate on pools and forecast", async () => {
        const appOff = await loggedIn();
        const apiOff = await openApi(appOff);
        expect((await apiOff.get(FORECAST_API)).status).toBe(403);
        expect((await appOff.get(FORECAST_PAGE)).status).toBe(404);
        expect((await apiOff.get(POOLS_PATH)).status).toBe(403);
        expect((await appOff.get("/admin/")).html).not.toContain(POOLS_LIST);
      });
    });
  },
);
