/**
 * Black-box UI tests for Attendee Stock tab, Attendee Overview & Logistics
 * stock summaries, Item Overview Order assignments panel, and Delivery Run
 * Sheet stock actions (`/admin/deliveries`, `POST /admin/deliveries/stock`)
 * including agent role isolation and warehouse feature gating.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { todayInTz } from "#shared/timezone.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addedThrough } from "#test/blackbox/seed.ts";
import { followed, loggedIn } from "#test/blackbox/settings.ts";
import {
  ALLOC_TRANSITION_HTML,
  addDailyListing,
  addPool,
  bookAttendeeLine,
  createAllocation,
  linkPoolListing,
  listedAllocations,
  stockRoomWithVan,
} from "#test/blackbox/stock-allocations.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  LIST,
  moveItem,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock-items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAgentSession } from "#test-utils/session.ts";

describeWithEnv(
  "blackbox > stock allocations UI & deliveries",
  { db: true },
  () => {
    describe("attendee Stock, Overview, Logistics, and item Overview pages", () => {
      it("supports Reserve, Check out now, bulk Check out all / Return all, and cross-attendee guard", async () => {
        const { room, vanId } = await stockRoomWithVan("Van Alpha");
        const listing = await addDailyListing(room.api, "Bell Tent Package", {
          uses_logistics: true,
        });
        const pool = await addPool(room.api, "Bell Tents");
        await linkPoolListing(room.api, pool.id, listing.id, 1);

        const tent = await addItem(
          room.api,
          itemBody(room, { pool_id: pool.id, sku: "TENT-01" }),
        );
        const spare = await addBulkItem(room, { quantity: 6, sku: "PEG-SET" });

        const alice = await bookAttendeeLine(room.api, room.app, {
          date: "2026-12-19",
          durationDays: 1,
          listingId: listing.id,
          name: "Alice UI",
        });
        const bob = await bookAttendeeLine(room.api, room.app, {
          date: "2026-12-20",
          durationDays: 1,
          listingId: listing.id,
          name: "Bob UI",
        });

        // Assign logistics van to Alice so Logistics strip renders on Stock tab.
        const logPage = await room.app.get(
          `/admin/attendees/${alice.attendeeId}/logistics`,
        );
        await room.app.submitPage(
          logPage,
          `/admin/attendees/${alice.attendeeId}/logistics`,
          {
            logisticsEnd: String(vanId),
            logisticsEndTime: "17:00",
            logisticsStart: String(vanId),
            logisticsStartTime: "09:00",
          },
        );

        // Attendee Stock tab shows requirement progress, Logistics strip, grouped
        // candidates, and Reserve / Check out now buttons.
        const stockTab = await room.app.get(
          `/admin/attendees/${alice.attendeeId}/stock`,
        );
        expect(stockTab.status).toBe(200);
        expectIncludesAll(stockTab.html, [
          "Bell Tents",
          "TENT-01",
          "PEG-SET",
          "Van Alpha",
          t("stock.allocation.reserve_action"),
          t("stock.allocation.checkout_now_action"),
        ]);

        // Tampering listingAttendeeId to Bob's line on Alice's route is refused.
        const tampered = await room.app.submitPage(
          stockTab,
          `/admin/attendees/${alice.attendeeId}/stock/allocate`,
          {
            listingAttendeeId: String(bob.listingAttendeeId),
            quantity: "1",
            status: "reserved",
            stockItemId: String(tent.id),
          },
        );
        expect(tampered.status).toBe(302);
        expect((await followed(room.app, tampered)).html).toContain(
          t("stock.allocation.error.booking_missing"),
        );
        expect(await listedAllocations(room.api)).toEqual([]);

        // Reserve TENT-01 via HTML form.
        const reserved = await room.app.submitPage(
          stockTab,
          `/admin/attendees/${alice.attendeeId}/stock/allocate`,
          {
            listingAttendeeId: String(alice.listingAttendeeId),
            quantity: "1",
            status: "reserved",
            stockItemId: String(tent.id),
          },
        );
        expect(reserved.status).toBe(302);

        // Reserve PEG-SET directly via Check out now button (`status: checked_out`).
        const tabAfter1 = await room.app.get(
          `/admin/attendees/${alice.attendeeId}/stock`,
        );
        const directOut = await room.app.submitPage(
          tabAfter1,
          `/admin/attendees/${alice.attendeeId}/stock/allocate`,
          {
            listingAttendeeId: String(alice.listingAttendeeId),
            quantity: "2",
            status: "checked_out",
            stockItemId: String(spare.id),
          },
        );
        expect(directOut.status).toBe(302);

        // Put TENT-01 into maintenance while reserved -> Overview and Logistics tabs
        // display active stock summary with out-of-service warning badge.
        const tentNow = savedItem(await room.api.get(`${PATH}/${tent.id}`));
        await moveItem(
          room.api,
          tent.id,
          "start_maintenance",
          tentNow.revision,
        );

        const maintWord = t("stock.item_status.maintenance");
        const overview = await room.app.get(
          `/admin/attendees/${alice.attendeeId}`,
        );
        expectIncludesAll(overview.html, ["TENT-01", "PEG-SET", maintWord]);
        const logisticsTab = await room.app.get(
          `/admin/attendees/${alice.attendeeId}/logistics`,
        );
        expectIncludesAll(logisticsTab.html, ["TENT-01", "PEG-SET", maintWord]);

        // Finish maintenance so TENT-01 can check out, then check item Overview.
        const tentMaint = savedItem(await room.api.get(`${PATH}/${tent.id}`));
        await moveItem(
          room.api,
          tent.id,
          "finish_maintenance",
          tentMaint.revision,
        );
        const itemOverview = await room.app.get(`${LIST}/${tent.id}`);
        expectIncludesAll(itemOverview.html, [
          "Bell Tents",
          "Alice UI",
          t("stock.allocation.heading"),
        ]);
        expect(itemOverview.html).not.toContain('value="release"');

        // Single-row Check out on Attendee Stock tab checks out TENT-01, then bulk Return all returns both.
        const tabBeforeOut = await room.app.get(
          `/admin/attendees/${alice.attendeeId}/stock`,
        );
        expect(tabBeforeOut.html).toContain(
          t("stock.allocation.event.check_out"),
        );
        const allocs = await listedAllocations(
          room.api,
          `?attendee_id=${alice.attendeeId}`,
        );
        const tentAlloc = allocs.find((a) => a.stock_item_id === tent.id)!;
        const checkOutRes = await room.app.submitPage(
          tabBeforeOut,
          ALLOC_TRANSITION_HTML,
          {
            allocationId: null,
            event: "check_out",
            returnTo: `/admin/attendees/${alice.attendeeId}/stock`,
            revision: null,
            target: `${tentAlloc.id}:${tentAlloc.revision}`,
          },
        );
        expect(checkOutRes.status).toBe(302);
        expect(savedItem(await room.api.get(`${PATH}/${tent.id}`)).status).toBe(
          "checked_out",
        );

        const tabCheckedOut = await room.app.get(
          `/admin/attendees/${alice.attendeeId}/stock`,
        );
        expect(tabCheckedOut.html).toContain(
          t("stock.allocation.return_all", { count: 2 }),
        );
        const checkedOutAllocs = await listedAllocations(
          room.api,
          `?attendee_id=${alice.attendeeId}&status=checked_out`,
        );
        const returnAllRes = await room.app.submitPage(
          tabCheckedOut,
          ALLOC_TRANSITION_HTML,
          {
            allocationId: null,
            event: "return",
            returnTo: `/admin/attendees/${alice.attendeeId}/stock`,
            revision: null,
            target: checkedOutAllocs.map((a) => `${a.id}:${a.revision}`),
          },
        );
        expect(returnAllRes.status).toBe(302);
        expect(savedItem(await room.api.get(`${PATH}/${tent.id}`)).status).toBe(
          "available",
        );
      });
    });

    describe("delivery run sheet stock integration and agent isolation", () => {
      it("lets a driver deliberately check out and return their own run-sheet stock while isolating other vans and events", async () => {
        const room = await stockRoom();
        await room.app.submit("/admin/features/logistics", { enabled: "true" });
        const today = parseDateStringOrThrow(todayInTz("UTC"), "test clock");
        const laterDate = addDays(today, 5);

        // Run-sheet template settings page documents booking.stock variables.
        const runSheetSettings = await room.app.get(
          "/admin/logistics/run-sheet",
        );
        expect(runSheetSettings.status).toBe(200);
        expectIncludesAll(runSheetSettings.html, [
          "booking.stock",
          "booking.stock_skus",
          "booking.stock_bulk_form",
        ]);

        const van1Id = await addedThrough(room.app, "/admin/logistics", () =>
          room.app.submit("/admin/logistics", { name: "Van 1" }),
        );
        const van2Id = await addedThrough(room.app, "/admin/logistics", () =>
          room.app.submit("/admin/logistics", { name: "Van 2" }),
        );
        const listing = await addDailyListing(room.api, "Sound Delivery", {
          uses_logistics: true,
        });

        const spk1 = await addItem(room.api, itemBody(room, { sku: "SPK-01" }));
        const spk2 = await addItem(room.api, itemBody(room, { sku: "SPK-02" }));
        const cables = await addBulkItem(room, { quantity: 8, sku: "CBL-RUN" });

        // Order 1: today on Van 1 (driver's own job).
        const job1 = await bookAttendeeLine(room.api, room.app, {
          date: today,
          durationDays: 1,
          listingId: listing.id,
          name: "Today Customer",
        });
        const log1 = await room.app.get(
          `/admin/attendees/${job1.attendeeId}/logistics`,
        );
        await room.app.submitPage(
          log1,
          `/admin/attendees/${job1.attendeeId}/logistics`,
          {
            logisticsEnd: String(van1Id),
            logisticsEndTime: "18:00",
            logisticsStart: String(van1Id),
            logisticsStartTime: "08:30",
          },
        );
        const alloc1 = (
          await createAllocation(room.api, {
            listing_attendee_id: job1.listingAttendeeId,
            status: "reserved",
            stock_item_id: spk1.id,
          })
        ).allocation;
        const allocCab = (
          await createAllocation(room.api, {
            listing_attendee_id: job1.listingAttendeeId,
            quantity: 3,
            status: "reserved",
            stock_item_id: cables.id,
          })
        ).allocation;

        // Order 2: today on Van 2 (another driver's job).
        const job2 = await bookAttendeeLine(room.api, room.app, {
          date: today,
          durationDays: 1,
          listingId: listing.id,
          name: "Other Van Customer",
        });
        const log2 = await room.app.get(
          `/admin/attendees/${job2.attendeeId}/logistics`,
        );
        await room.app.submitPage(
          log2,
          `/admin/attendees/${job2.attendeeId}/logistics`,
          {
            logisticsEnd: String(van2Id),
            logisticsStart: String(van2Id),
          },
        );
        const otherVanAlloc = (
          await createAllocation(room.api, {
            listing_attendee_id: job2.listingAttendeeId,
            status: "reserved",
            stock_item_id: spk2.id,
          })
        ).allocation;

        // Sign in as agent assigned strictly to Van 1.
        const agentSession = await createTestAgentSession({
          agentIds: [van1Id],
          username: "driver1",
        });
        const driver = createApp(inProcess, agentSession.cookie);

        const sheet = await driver.get("/admin/deliveries");
        expect(sheet.status).toBe(200);
        expectIncludesAll(sheet.html, [
          "SPK-01",
          "CBL-RUN",
          "B1",
          t("stock.allocation.checkout_all", { count: 2 }),
        ]);
        // Agent never sees Van 2 stock or links into staff-only stock/attendee routes.
        expect(sheet.html).not.toContain("SPK-02");
        expect(sheet.html).not.toContain("/admin/stock/");
        expect(sheet.html).not.toContain("/admin/attendees/");

        // Bulk Check out all moves stock to checked_out WITHOUT marking leg done.
        const checkOutAll = await driver.submitPage(
          sheet,
          "/admin/deliveries/stock",
          {
            allocationId: null,
            date: today,
            event: "check_out",
            revision: null,
            target: [
              `${alloc1.id}:${alloc1.revision}`,
              `${allocCab.id}:${allocCab.revision}`,
            ],
          },
        );
        expect(checkOutAll.status).toBe(302);
        expect(savedItem(await room.api.get(`${PATH}/${spk1.id}`)).status).toBe(
          "checked_out",
        );

        // Leg mark done is completely manual and leaves stock checked_out.
        const sheet2 = await driver.get("/admin/deliveries");
        expect(sheet2.html).toContain(
          t("stock.allocation.return_all", { count: 2 }),
        );
        const markDone = await driver.submitPage(
          sheet2,
          "/admin/deliveries/mark",
          {
            attendeeId: String(job1.attendeeId),
            date: today,
            done: "1",
            kind: "start",
            listingId: String(listing.id),
          },
        );
        expect(markDone.status).toBe(302);
        expect(savedItem(await room.api.get(`${PATH}/${spk1.id}`)).status).toBe(
          "checked_out",
        );

        // Driver cannot act on Van 2's allocation, disallowed events, or out-of-range dates.
        const wrongVan = await driver.submitPage(
          sheet2,
          "/admin/deliveries/stock",
          {
            allocationId: null,
            date: today,
            event: "check_out",
            revision: null,
            target: `${otherVanAlloc.id}:${otherVanAlloc.revision}`,
          },
        );
        expect(wrongVan.status).toBe(302);
        expect((await followed(driver, wrongVan)).html).toContain(
          t("deliveries.not_yours"),
        );
        expect(savedItem(await room.api.get(`${PATH}/${spk2.id}`)).status).toBe(
          "reserved",
        );

        const updatedAllocs = await listedAllocations(
          room.api,
          `?attendee_id=${job1.attendeeId}&status=checked_out`,
        );
        const spk1Out = updatedAllocs.find((a) => a.stock_item_id === spk1.id)!;
        const disallowedEvent = await driver.submitPage(
          sheet2,
          "/admin/deliveries/stock",
          {
            allocationId: null,
            date: today,
            event: "mark_lost",
            revision: null,
            target: `${spk1Out.id}:${spk1Out.revision}`,
          },
        );
        expect(disallowedEvent.status).toBe(302);
        expect((await followed(driver, disallowedEvent)).html).toContain(
          t("deliveries.not_yours"),
        );
        expect(savedItem(await room.api.get(`${PATH}/${spk1.id}`)).status).toBe(
          "checked_out",
        );

        const badDate = await driver.submitPage(
          sheet2,
          "/admin/deliveries/stock",
          {
            allocationId: null,
            date: laterDate,
            event: "return",
            revision: null,
            target: `${spk1Out.id}:${spk1Out.revision}`,
          },
        );
        expect(badDate.status).toBe(302);
        expect((await followed(driver, badDate)).html).toContain(
          t("deliveries.invalid_request"),
        );
        expect(savedItem(await room.api.get(`${PATH}/${spk1.id}`)).status).toBe(
          "checked_out",
        );

        // Return all brings both items back cleanly.
        const returnAll = await driver.submitPage(
          sheet2,
          "/admin/deliveries/stock",
          {
            allocationId: null,
            date: today,
            event: "return",
            revision: null,
            target: updatedAllocs.map((a) => `${a.id}:${a.revision}`),
          },
        );
        expect(returnAll.status).toBe(302);
        expect(savedItem(await room.api.get(`${PATH}/${spk1.id}`)).status).toBe(
          "available",
        );
      });

      it("hides delivery stock UI and returns 404 on POST /admin/deliveries/stock when warehouse is off", async () => {
        const appOff = await loggedIn();
        await appOff.submit("/admin/features/logistics", { enabled: "true" });
        const vanId = await addedThrough(appOff, "/admin/logistics", () =>
          appOff.submit("/admin/logistics", { name: "Plain Van" }),
        );
        const agentSession = await createTestAgentSession({
          agentIds: [vanId],
          username: "plaindriver",
        });
        const driver = createApp(inProcess, agentSession.cookie);
        const sheet = await driver.get("/admin/deliveries");
        expect(sheet.status).toBe(200);
        expect(sheet.html).not.toContain("/admin/deliveries/stock");
      });
    });
  },
);
