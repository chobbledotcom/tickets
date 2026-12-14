/**
 * Black-box edge-case coverage for HTML allocation forms, loss warning flashes,
 * safe returnTo redirects, read-only tabs, and 1-day delivery run sheets.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { todayInTz } from "#shared/timezone.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { followed } from "#test/blackbox/settings.ts";
import {
  ALLOC_TRANSITION_HTML,
  addDailyListing,
  bookAttendeeLine,
  createAllocation,
  linkItemListing,
  stockRoomWithVan,
} from "#test/blackbox/stock-allocations.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  LIST,
} from "#test/blackbox/stock-items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestAgentSession } from "#test-utils/session.ts";

describeWithEnv(
  "blackbox > stock allocations HTML and delivery edges",
  { db: true },
  () => {
    it("covers HTML allocation errors, loss warnings, safe returnTo, read-only tabs, and 1-day delivery edges", async () => {
      const { room, vanId } = await stockRoomWithVan("Van Solo");
      const today = parseDateStringOrThrow(todayInTz("UTC"), "today");
      const daily = await addDailyListing(room.api, "Same Day Hire", {
        uses_logistics: true,
      });
      const undated = await addListing(room.api, {
        max_attendees: 10,
        name: "Undated Item Hire",
      });
      const unit = await addItem(room.api, itemBody(room, { sku: "UNIT-E1" }));
      const bulk = await addBulkItem(room, { quantity: 5, sku: "BULK-E1" });
      await linkItemListing(room.api, unit.id, daily.id, 1);

      const job = await bookAttendeeLine(room.api, room.app, {
        date: today,
        durationDays: 1,
        listingId: daily.id,
        name: "Same Day Job",
      });
      const futureJob = await bookAttendeeLine(room.api, room.app, {
        date: "2026-12-28",
        durationDays: 1,
        listingId: daily.id,
        name: "Future Job",
      });
      const undatedJob = await bookAttendeeLine(room.api, room.app, {
        listingId: undated.id,
        name: "Undated Job",
      });

      // Assign Van Solo to drop-off only (collection unset) and mark drop-off done.
      const logPage = await room.app.get(
        `/admin/attendees/${job.attendeeId}/logistics`,
      );
      await room.app.submitPage(
        logPage,
        `/admin/attendees/${job.attendeeId}/logistics`,
        {
          logisticsEnd: "",
          logisticsEndTime: "",
          logisticsStart: String(vanId),
          logisticsStartTime: "08:30",
        },
      );
      const agentSession = await createTestAgentSession({
        agentIds: [vanId],
        username: "solodriver",
      });
      const driver = createApp(inProcess, agentSession.cookie);
      await driver.submitPage(
        await driver.get("/admin/deliveries"),
        "/admin/deliveries/mark",
        {
          attendeeId: String(job.attendeeId),
          date: today,
          done: "1",
          kind: "start",
          listingId: String(daily.id),
        },
      );

      const stockTab = await room.app.get(
        `/admin/attendees/${job.attendeeId}/stock`,
      );
      expectIncludesAll(stockTab.html, [
        "UNIT-E1",
        "Van Solo",
        t("stock.allocation.leg_done"),
      ]);

      // Invalid HTML allocate form + refused conflict HTML allocate form.
      const badForm = await room.app.submitPage(
        stockTab,
        `/admin/attendees/${job.attendeeId}/stock/allocate`,
        {
          listingAttendeeId: String(job.listingAttendeeId),
          quantity: "1",
          status: "reserved",
          stockItemId: "",
        },
      );
      expect((await followed(room.app, badForm)).html).toContain(
        t("stock.allocation.error.item_missing"),
      );

      const unitOut = (
        await createAllocation(room.api, {
          listing_attendee_id: job.listingAttendeeId,
          status: "checked_out",
          stock_item_id: unit.id,
        })
      ).allocation;
      await createAllocation(room.api, {
        listing_attendee_id: futureJob.listingAttendeeId,
        status: "reserved",
        stock_item_id: unit.id,
      });

      const conflictForm = await room.app.submitPage(
        stockTab,
        `/admin/attendees/${job.attendeeId}/stock/allocate`,
        {
          listingAttendeeId: String(job.listingAttendeeId),
          quantity: "1",
          status: "reserved",
          stockItemId: String(unit.id),
        },
      );
      expect((await followed(room.app, conflictForm)).html).toContain(
        t("stock.allocation.error.date_conflict_day", { day: today }),
      );

      // Assign Van Solo to BOTH legs on 1-day hire: dedupe + single-allocation no-bulk + stale refusal.
      await room.app.submitPage(
        await room.app.get(`/admin/attendees/${job.attendeeId}/logistics`),
        `/admin/attendees/${job.attendeeId}/logistics`,
        {
          logisticsEnd: String(vanId),
          logisticsEndTime: "16:00",
          logisticsStart: String(vanId),
          logisticsStartTime: "08:30",
        },
      );
      const driverSheet = await driver.get("/admin/deliveries");
      expect(driverSheet.html).toContain("UNIT-E1");
      expect(driverSheet.html).not.toContain(
        t("stock.allocation.return_all", { count: 2 }),
      );

      const staleDelivery = await driver.submitPage(
        driverSheet,
        "/admin/deliveries/stock",
        {
          allocationId: String(unitOut.id),
          date: today,
          event: "return",
          revision: String(unitOut.revision + 5),
        },
      );
      expect((await followed(driver, staleDelivery)).html).toContain(
        t("stock.allocation.error.stale"),
      );

      const bulkOut = (
        await createAllocation(room.api, {
          listing_attendee_id: job.listingAttendeeId,
          quantity: 3,
          status: "checked_out",
          stock_item_id: bulk.id,
        })
      ).allocation;
      await createAllocation(room.api, {
        listing_attendee_id: undatedJob.listingAttendeeId,
        quantity: 1,
        status: "reserved",
        stock_item_id: bulk.id,
      });
      await createAllocation(room.api, {
        listing_attendee_id: futureJob.listingAttendeeId,
        quantity: 3,
        status: "reserved",
        stock_item_id: bulk.id,
      });
      const bulkPage = await room.app.get(`${LIST}/${bulk.id}`);
      expect(bulkPage.status).toBe(200);
      expect(bulkPage.html).toContain("Undated Job");

      // Read-only Attendee Overview, Stock tab, and Deliveries run sheet.
      {
        using _readOnly = withEnv({ READ_ONLY_FROM: "2020-01-01" });
        const roOverview = await room.app.get(
          `/admin/attendees/${job.attendeeId}`,
        );
        expect(roOverview.html).not.toContain(
          t("stock.allocation.manage_link"),
        );
        const roStock = await room.app.get(
          `/admin/attendees/${job.attendeeId}/stock`,
        );
        expect(roStock.status).toBe(302);
        const roSheet = await driver.get("/admin/deliveries");
        expect(roSheet.html).not.toContain("/admin/deliveries/stock");
      }

      // Transition HTML errors (invalid form, duplicate targets, unsafe returnTo) and both loss warnings.
      const pageWithForms = await room.app.get(`${LIST}/${unit.id}`);
      const badTransition = await room.app.submitPage(
        pageWithForms,
        ALLOC_TRANSITION_HTML,
        {
          allocationId: String(unitOut.id),
          event: "bogus",
          returnTo: "https://evil.test/steal",
          revision: String(unitOut.revision),
        },
      );
      expect(badTransition.headers.get("location")).toContain(LIST);

      const dupPair = `${unitOut.id}:${unitOut.revision}`;
      const dupTransition = await room.app.submitPage(
        pageWithForms,
        ALLOC_TRANSITION_HTML,
        {
          allocationId: null,
          event: "return",
          returnTo: `${LIST}/${unit.id}`,
          revision: null,
          target: [dupPair, dupPair],
        },
      );
      expect((await followed(room.app, dupTransition)).html).toContain(
        t("stock.allocation.error.stale"),
      );

      const missingTransition = await room.app.submitPage(
        pageWithForms,
        ALLOC_TRANSITION_HTML,
        {
          allocationId: "99999",
          event: "return",
          returnTo: `${LIST}/${unit.id}`,
          revision: "1",
        },
      );
      expect((await followed(room.app, missingTransition)).html).toContain(
        t("stock.allocation.error.not_found"),
      );

      const unitLost = await room.app.submitPage(
        pageWithForms,
        ALLOC_TRANSITION_HTML,
        {
          allocationId: String(unitOut.id),
          event: "mark_lost",
          returnTo: `${LIST}/${unit.id}`,
          revision: String(unitOut.revision),
        },
      );
      expect((await followed(room.app, unitLost)).html).toContain(
        t("stock.allocation.warning.unit_future_reservations", {
          count: 1,
          sku: "UNIT-E1",
        }),
      );

      const bulkLost = await room.app.submitPage(
        bulkPage,
        ALLOC_TRANSITION_HTML,
        {
          allocationId: String(bulkOut.id),
          event: "mark_lost",
          returnTo: `${LIST}/${bulk.id}`,
          revision: String(bulkOut.revision),
        },
      );
      expect((await followed(room.app, bulkLost)).html).toContain(
        t("stock.allocation.warning.bulk_future_shortage", {
          count: 2,
          sku: "BULK-E1",
        }),
      );

      // No stock left on 2026-12-28 -> Stock tab renders no-candidates state.
      const extraRes = await room.api.post("/api/admin/attendees", {
        email: "no.stock@example.test",
        lines: [
          {
            date: "2026-12-28",
            durationDays: 1,
            listingId: daily.id,
            quantity: 1,
          },
        ],
        name: "No Stock Left",
      });
      expect(extraRes.status).toBe(201);
      const extraId = (extraRes.body as { attendee: { id: number } }).attendee
        .id;
      const noCandTab = await room.app.get(`/admin/attendees/${extraId}/stock`);
      expect(noCandTab.html).toContain(t("stock.allocation.no_candidates"));
    });
  },
);
