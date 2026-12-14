/**
 * Black-box edge-case coverage for stock pools, listing-side link forms,
 * forecast empty/error states, and allocation API validation & zero-warning losses.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { stockForecastPage } from "#templates/admin/stock/forecast.tsx";
import { addListing } from "#test/blackbox/seed.ts";
import { followed } from "#test/blackbox/settings.ts";
import {
  ALLOC_PATH,
  addDailyListing,
  addPool,
  allocateApi,
  allocationRefusal,
  bookAttendeeLine,
  createAllocation,
  deletePool,
  FORECAST_API,
  FORECAST_PAGE,
  linkItemListing,
  linkPoolListing,
  moveAllocation,
  POOLS_LIST,
  POOLS_PATH,
  transitionAllocationApi,
} from "#test/blackbox/stock-allocations.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  LIST,
  moveItem,
  PATH,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { raced } from "#test/blackbox/stock-locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

describeWithEnv(
  "blackbox > stock pools and forecast edges",
  { db: true },
  () => {
    it("covers pool edit, supply counts, listing-side attach/detach, item pool select, and forecast edges", async () => {
      const room = await stockRoom();
      const emptyPool = await addPool(room.api, "Empty Pool");
      const mixPool = await addPool(room.api, "Mixed Pool");
      await addItem(
        room.api,
        itemBody(room, { pool_id: mixPool.id, sku: "MIX-OK" }),
      );
      const broken = await addItem(
        room.api,
        itemBody(room, { pool_id: mixPool.id, sku: "MIX-BRK" }),
      );
      expect(
        (
          await moveItem(
            room.api,
            broken.id,
            "start_maintenance",
            broken.revision,
          )
        ).status,
      ).toBe(200);

      const listPage = await room.app.get(POOLS_LIST);
      expect(listPage.status).toBe(200);
      expectIncludesAll(listPage.html, ["Empty Pool", "Mixed Pool"]);

      const editPage = await room.app.get(`${POOLS_LIST}/${emptyPool.id}/edit`);
      expect(editPage.status).toBe(200);
      const saved = await room.app.submitPage(
        editPage,
        `${POOLS_LIST}/${emptyPool.id}/edit`,
        { name: "Renamed Empty Pool" },
      );
      expect(saved.status).toBe(302);
      expect((await followed(room.app, saved)).html).toContain(
        "Renamed Empty Pool",
      );

      expect(
        (await room.api.put(`${POOLS_PATH}/99999`, { name: "Ghost" })).status,
      ).toBe(404);
      expect((await deletePool(room.api, 99999, "Ghost")).status).toBe(404);

      // New item form renders pool dropdown options when pools exist.
      const newItemForm = await room.app.get(`${LIST}/new`);
      expect(newItemForm.status).toBe(200);
      expectIncludesAll(newItemForm.html, ["Renamed Empty Pool", "Mixed Pool"]);

      // Listing Stock tab: attach pool & item from listing side, detach from both sides.
      const listing = await addDailyListing(room.api, "Edge Hire");
      const listingStockPath = `/admin/listing/${listing.id}/stock`;
      const attachPoolRes = await room.app.submitPage(
        await room.app.get(listingStockPath),
        `${listingStockPath}/pools`,
        { poolId: String(emptyPool.id), quantityRequired: "1" },
      );
      expect(attachPoolRes.status).toBe(302);
      const afterPoolAttach = await room.app.get(listingStockPath);
      expect(afterPoolAttach.html).toContain("Renamed Empty Pool");

      // Duplicate & missing pool attach refusals on listing-side form.
      const dupPoolAttach = await room.app.submitPage(
        afterPoolAttach,
        `${listingStockPath}/pools`,
        { poolId: String(emptyPool.id), quantityRequired: "1" },
      );
      expect((await followed(room.app, dupPoolAttach)).html).toContain(
        t("stock.pool.error.listing_already_attached"),
      );
      const missingPoolAttach = await room.app.submitPage(
        afterPoolAttach,
        `${listingStockPath}/pools`,
        { poolId: "99999", quantityRequired: "1" },
      );
      expect((await followed(room.app, missingPoolAttach)).html).toContain(
        t("stock.listing_stock.choose_pool"),
      );

      // Concurrent delete vs delete and update vs delete exercise transactional notFound.
      const raceDel = await addPool(room.api, "Race Del");
      const racedDels = await raced([
        deletePool(room.api, raceDel.id, raceDel.name),
        deletePool(room.api, raceDel.id, raceDel.name),
      ]);
      expect(racedDels.map(([status]) => status)).toEqual([200, 404]);
      const raceUpd = await addPool(room.api, "Race Upd");
      const racedUpdDel = await raced([
        room.api.put(`${POOLS_PATH}/${raceUpd.id}`, { name: "Race Upd 2" }),
        deletePool(room.api, raceUpd.id, raceUpd.name),
      ]);
      expect([
        [200, 200],
        [200, 404],
      ]).toContainEqual(racedUpdDel.map(([status]) => status));

      const detachFromListing = await room.app.submitPage(
        afterPoolAttach,
        `${POOLS_LIST}/${emptyPool.id}/listings/${listing.id}/detach`,
        { from: "listing" },
      );
      expect(detachFromListing.status).toBe(302);
      expect(detachFromListing.headers.get("location")).toContain(
        listingStockPath,
      );

      await linkPoolListing(room.api, emptyPool.id, listing.id, 1);
      const detachFromPool = await room.app.submitPage(
        await room.app.get(`${POOLS_LIST}/${emptyPool.id}`),
        `${POOLS_LIST}/${emptyPool.id}/listings/${listing.id}/detach`,
        {},
      );
      expect(detachFromPool.status).toBe(302);
      expect(detachFromPool.headers.get("location")).toContain(
        `${POOLS_LIST}/${emptyPool.id}`,
      );

      const loose = await addItem(room.api, itemBody(room, { sku: "LOOSE-1" }));
      const attachItemRes = await room.app.submitPage(
        await room.app.get(listingStockPath),
        listingStockPath,
        { quantityRequired: "1", stockItemId: String(loose.id) },
      );
      expect(attachItemRes.status).toBe(302);
      const detachItemFromListing = await room.app.submitPage(
        await room.app.get(listingStockPath),
        `${LIST}/${loose.id}/listings/${listing.id}/detach`,
        { from: "listing" },
      );
      expect(detachItemFromListing.status).toBe(302);
      expect(detachItemFromListing.headers.get("location")).toContain(
        listingStockPath,
      );

      await linkItemListing(room.api, loose.id, listing.id, 1);
      const detachItemFromItem = await room.app.submitPage(
        await room.app.get(`${LIST}/${loose.id}`),
        `${LIST}/${loose.id}/listings/${listing.id}/detach`,
        {},
      );
      expect(detachItemFromItem.status).toBe(302);
      expect(detachItemFromItem.headers.get("location")).toContain(
        `${LIST}/${loose.id}`,
      );

      {
        using _readOnly = withEnv({ READ_ONLY_FROM: "2020-01-01" });
        const roPool = await room.app.get(`${POOLS_LIST}/${mixPool.id}`);
        expect(roPool.status).toBe(200);
        expect(roPool.html).not.toContain("/edit");
      }

      const emptyApi = await room.api.get(
        `${FORECAST_API}?from=2026-12-20&to=2026-12-22`,
      );
      expect(emptyApi.status).toBe(200);
      const emptyHtml = await room.app.get(
        `${FORECAST_PAGE}?from=2026-12-20&to=2026-12-22`,
      );
      expect(emptyHtml.status).toBe(200);
      expect(emptyHtml.html).toContain(t("stock.forecast.none"));

      const badToOnly = await room.app.get(`${FORECAST_PAGE}?to=not-a-date`);
      expect(badToOnly.status).toBe(400);
      expect(badToOnly.html).toContain(t("stock.forecast.error.invalid_date"));

      // Pure forecast template renders alert-only, unassigned-only, and null-SKU alerts.
      const d1 = parseDateStringOrThrow("2026-06-13", "day1");
      const d2 = parseDateStringOrThrow("2026-06-14", "day2");
      const rendered = stockForecastPage(
        {
          forecast: {
            alertCount: 1,
            bookingsNeedingStock: 1,
            days: [
              {
                alerts: [
                  {
                    attendeeId: 5,
                    attendeeName: "Refunded Eve",
                    kind: "refunded_with_stock",
                    listingAttendeeId: 50,
                    sku: null,
                    stockItemId: null,
                  },
                ],
                date: d1,
                resources: [],
                unassignedBookings: [],
              },
              {
                alerts: [],
                date: d2,
                resources: [],
                unassignedBookings: [
                  {
                    attendeeId: 6,
                    attendeeName: "Waiting Sam",
                    listingAttendeeId: 60,
                    listingName: "Marquee",
                    unassignedCount: 2,
                  },
                ],
              },
            ],
            outOfServiceItems: 0,
            shortageDays: 0,
            undatedActiveAllocations: 2,
          },
          from: d1,
          to: d2,
          today: parseDateStringOrThrow("2026-06-12", "today"),
        },
        { adminLevel: "owner" },
      );
      expectIncludesAll(rendered, ["Refunded Eve", "Waiting Sam"]);
    });

    it("covers allocation API validation, missing rows, kit blockers, undated bulk conflict, and zero-warning losses", async () => {
      const room = await stockRoom();
      const daily = await addDailyListing(room.api, "Stage Kit");
      const undatedListing = await addListing(room.api, {
        max_attendees: 10,
        name: "Undated Sound",
      });
      const parent = await addItem(room.api, itemBody(room, { sku: "KIT-P1" }));
      const bulkAcc = await addBulkItem(room, { quantity: 2, sku: "KIT-BLK" });
      const oosAcc = await addItem(
        room.api,
        itemBody(room, { item_kind: "accessory", sku: "KIT-OOS" }),
      );
      const booking = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-19",
        durationDays: 1,
        listingId: daily.id,
        name: "API Customer",
      });
      const undatedBooking = await bookAttendeeLine(room.api, room.app, {
        listingId: undatedListing.id,
        name: "Undated Customer",
      });

      expect(
        (await room.api.post(ALLOC_PATH, { stock_item_id: -1 })).status,
      ).toBe(400);
      const missingBooking = await allocateApi(room.api, {
        listing_attendee_id: 999999,
        stock_item_id: 1,
      });
      expect([
        missingBooking.status,
        (missingBooking.body as { error: string }).error,
      ]).toEqual(allocationRefusal("booking_missing"));
      const missingItem = await allocateApi(room.api, {
        listing_attendee_id: booking.listingAttendeeId,
        stock_item_id: 999999,
      });
      expect([
        missingItem.status,
        (missingItem.body as { error: string }).error,
      ]).toEqual(allocationRefusal("item_missing"));
      expect(
        (await transitionAllocationApi(room.api, 999999, "check_out", 1))
          .status,
      ).toBe(404);

      // Zero-quantity booking line refuses allocation with booking_no_quantity.
      const zeroed = await bookAttendeeLine(room.api, room.app, {
        listingId: undatedListing.id,
        name: "Zeroed Customer",
      });
      const zeroEditPage = await room.app.get(
        `/admin/attendees/${zeroed.attendeeId}/edit`,
      );
      const zeroEdit = await room.app.submitPage(
        zeroEditPage,
        `/admin/attendees/${zeroed.attendeeId}`,
        { noqty0: "1", qty0: "0" },
      );
      expect(zeroEdit.status).toBe(302);
      const zeroAlloc = await allocateApi(room.api, {
        listing_attendee_id: zeroed.listingAttendeeId,
        stock_item_id: 1,
      });
      expect([
        zeroAlloc.status,
        (zeroAlloc.body as { error: string }).error,
      ]).toEqual(allocationRefusal("booking_no_quantity"));
      const emptyStockTab = await room.app.get(
        `/admin/attendees/${zeroed.attendeeId}/stock`,
      );
      expect(emptyStockTab.status).toBe(200);
      expect(emptyStockTab.html).toContain(t("stock.allocation.no_bookings"));

      // Kit blockers: bulk insufficient_quantity + out-of-service item_unavailable.
      await room.api.post(`${PATH}/${parent.id}/accessories`, {
        accessory_item_id: bulkAcc.id,
        quantity_required: 3,
        required_in_kit: true,
      });
      await room.api.post(`${PATH}/${parent.id}/accessories`, {
        accessory_item_id: oosAcc.id,
        quantity_required: 1,
        required_in_kit: true,
      });
      expect(
        (
          await moveItem(
            room.api,
            oosAcc.id,
            "start_maintenance",
            oosAcc.revision,
          )
        ).status,
      ).toBe(200);

      const kitConflict = await allocateApi(room.api, {
        include_kit: true,
        listing_attendee_id: booking.listingAttendeeId,
        stock_item_id: parent.id,
      });
      expect(kitConflict.status).toBe(409);
      expect(kitConflict.body).toMatchObject({
        blockers: [
          {
            available: 2,
            conflict_day: "2026-12-19",
            reason: "insufficient_quantity",
            sku: "KIT-BLK",
          },
          { reason: "item_unavailable", sku: "KIT-OOS" },
        ],
        code: "kit_blocked",
      });

      // Undated bulk over-allocation formats insufficient_quantity without a day.
      const bulkOver = await allocateApi(room.api, {
        listing_attendee_id: undatedBooking.listingAttendeeId,
        quantity: 5,
        stock_item_id: bulkAcc.id,
      });
      expect(bulkOver.status).toBe(409);
      expect((bulkOver.body as { error: string }).error).toBe(
        t("stock.allocation.error.insufficient_quantity_detail", {
          available: 2,
          requested: 5,
        }),
      );

      // mark_lost with ZERO future reservations / shortage emits empty warnings.
      const soloUnit = await addItem(
        room.api,
        itemBody(room, { sku: "SOLO-U" }),
      );
      const unitOut = (
        await createAllocation(room.api, {
          listing_attendee_id: booking.listingAttendeeId,
          status: "checked_out",
          stock_item_id: soloUnit.id,
        })
      ).allocation;
      expect(
        (
          await moveAllocation(
            room.api,
            unitOut.id,
            "mark_lost",
            unitOut.revision,
          )
        ).warnings,
      ).toEqual([]);

      const bulkOut = (
        await createAllocation(room.api, {
          listing_attendee_id: booking.listingAttendeeId,
          quantity: 1,
          status: "checked_out",
          stock_item_id: bulkAcc.id,
        })
      ).allocation;
      expect(
        (
          await moveAllocation(
            room.api,
            bulkOut.id,
            "mark_lost",
            bulkOut.revision,
          )
        ).warnings,
      ).toEqual([]);
    });
  },
);
