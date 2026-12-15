/** Black-box tests for delivery leg scoping, staff date persistence, mark_lost, and warehouse gates. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  followed,
  formToken,
  loggedIn,
  redirectOf,
} from "#test/blackbox/settings.ts";
import {
  ALLOC_TRANSITION_HTML,
  deliveryRoom,
  linkItemListing,
  markDone,
  pressStock,
  SHEET,
  today,
} from "#test/blackbox/stock-allocations.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { assignOwnerAgents } from "#test-utils/deliveries.ts";
import { createTestEditorSession, testCsrfToken } from "#test-utils/session.ts";

describeWithEnv(
  "blackbox > stock deliveries and feature gates",
  { db: true },
  () => {
    it("shows kit requirements, scopes same-customer leg actions, keeps staff date, and guards mark_lost", async () => {
      const room = await deliveryRoom("Leg Scope Hire", "Van Main");
      const { api, app, daily, driver, vanId } = room;
      const date = today();
      const yesterday = addDays(date, -1);
      const future = addDays(date, 5);

      // P2.1: Attendee Stock tab expands required kit accessories from linked parent items.
      const pa = await room.unit("PA-KIT", { name: "Main PA" });
      const mic = await room.unit("MIC-KIT", {
        item_kind: "accessory",
        name: "Kit Mic",
      });
      await room.requireAccessory(pa, mic);
      await linkItemListing(api, pa.id, daily.id, 1);

      // P2.2: same customer, same listing, two booking lines on one day (collection + drop-off).
      const multiRes = await api.post("/api/admin/attendees", {
        email: "split@example.test",
        lines: [
          {
            date: yesterday,
            durationDays: 2,
            listingId: daily.id,
            quantity: 1,
          },
          { date, durationDays: 2, listingId: daily.id, quantity: 1 },
        ],
        name: "Split Lines Customer",
      });
      expect(multiRes.status).toBe(201);
      const multiId = v.parse(
        v.object({ attendee: v.object({ id: v.number() }) }),
        multiRes.body,
      ).attendee.id;
      const multiPath = `/admin/attendees/${multiId}`;
      const multiTab = await app.get(`${multiPath}/stock`);
      expectIncludesAll(multiTab.html, [
        t("stock.allocation.requirement_progress", {
          allocated: 0,
          name: "PA-KIT — Main PA",
          required: 1,
        }),
        t("stock.allocation.requirement_progress", {
          allocated: 0,
          name: "MIC-KIT — Kit Mic",
          required: 1,
        }),
      ]);
      const lineIds = [
        ...multiTab.html.matchAll(
          /name="listingAttendeeId"[^>]*value="(\d+)"/g,
        ),
      ].map((match) => Number(match[1]));
      expect(lineIds).toHaveLength(2);
      const collectLine = {
        listingAttendeeId: requireValue(lineIds[0], "First booking line id"),
      };
      const dropLine = {
        listingAttendeeId: requireValue(lineIds[1], "Second booking line id"),
      };
      await room.assign({ path: multiPath });

      const collectOut = await room.unit("COL-OUT");
      const collectRes = await room.unit("COL-RES");
      const dropRes = await room.unit("DRP-RES");
      const dropOut = await room.unit("DRP-OUT");
      const colOutRow = await room.checkOut(collectLine, collectOut);
      await room.reserve(collectLine, collectRes);
      const drpResRow = await room.reserve(dropLine, dropRes);
      await room.checkOut(dropLine, dropOut);

      const driverSheet = await driver.get(SHEET);
      expect(driverSheet.status).toBe(200);
      expectIncludesAll(driverSheet.html, [
        `value="${drpResRow.id}"`,
        `value="${colOutRow.id}"`,
      ]);
      expect(driverSheet.html).not.toContain(
        t("stock.allocation.checkout_all", { count: 2 }),
      );
      expect(driverSheet.html).not.toContain(
        t("stock.allocation.return_all", { count: 2 }),
      );
      // Agent posting selectedDate stays on /admin/deliveries (no ?date=).
      const agentPost = await pressStock(
        driver,
        driverSheet,
        t("stock.allocation.event.check_out"),
        { selectedDate: future },
      );
      const agentLocation = redirectOf(agentPost);
      expect(agentLocation).toMatch(/^\/admin\/deliveries\?flash=/);
      expect(agentLocation).not.toContain("date=");

      const take = await room.reserve(collectLine, await room.unit("A-LOG"));
      const give = await room.reserve(dropLine, await room.unit("B-LOG"));
      const batch = await app.submitPage(
        await app.get(`${multiPath}/stock`),
        ALLOC_TRANSITION_HTML,
        {
          allocationId: null,
          event: "check_out",
          revision: null,
          target: [take, give].map((row) => `${row.id}:${row.revision}`),
        },
      );
      expect(batch.status).toBe(302);
      const history = await getAttendeeActivityLog(multiId);
      for (const id of lineIds) {
        expect(history.map((entry) => entry.message)).toContain(
          `Booking ${id}: Check out (1 stock assignment)`,
        );
      }

      // P2.6: staff viewing /admin/deliveries?date=<future> keeps ?date= on mark + stock redirects.
      await assignOwnerAgents([vanId]);
      const futureJob = await room.book("Future Staff Job", future);
      await room.assign(futureJob);
      const staffUnit = await room.unit("STF-01");
      const staffHold = await room.reserve(futureJob, staffUnit);
      const staffSheet = await app.get(`${SHEET}?date=${future}`);
      expect(staffSheet.status).toBe(200);
      expect(redirectOf(await markDone(app, staffSheet))).toContain(
        `${SHEET}?date=${future}&`,
      );
      const staffOut = await pressStock(
        app,
        await app.get(`${SHEET}?date=${future}`),
        t("stock.allocation.event.check_out"),
      );
      expect(redirectOf(staffOut)).toContain(`${SHEET}?date=${future}&`);
      const staffStale = await app.submitPage(
        await app.get(`${SHEET}?date=${future}`),
        `${SHEET}/stock`,
        {
          allocationId: String(staffHold.id),
          date: future,
          event: "return",
          revision: String(staffHold.revision + 9),
          selectedDate: future,
        },
      );
      expect(redirectOf(staffStale)).toContain(`${SHEET}?date=${future}&`);

      // P2.7: mark_lost confirmation edge cases (404, non-checked_out redirect, invalid revision POST).
      expect(
        (await app.get("/admin/stock/allocations/999999/mark-lost")).status,
      ).toBe(404);
      const confirmPage = await app.get(
        `/admin/stock/allocations/${staffHold.id}/mark-lost`,
      );
      expect(confirmPage.status).toBe(200);
      const badRevPost = await app.submitPage(
        confirmPage,
        `/admin/stock/allocations/${staffHold.id}/mark-lost`,
        { returnUrl: "https://evil.test", revision: "not-a-number" },
      );
      expect(redirectOf(badRevPost)).toMatch(
        /^\/admin\/stock\/items\/\d+\?flash=/,
      );
      expect((await followed(app, badRevPost)).html).toContain(
        t("stock.allocation.error.invalid_request"),
      );
      const reservedOnly = await room.reserve(
        futureJob,
        await room.unit("RES-ONLY"),
      );
      const wrongState = await app.get(
        `/admin/stock/allocations/${reservedOnly.id}/mark-lost`,
      );
      expect((await followed(app, wrongState)).html).toContain(
        t("stock.allocation.mark_lost_not_checked_out"),
      );
    });

    it("enforces warehouse feature flag across all stock routes while returning 403 to outsiders", async () => {
      const owner = await loggedIn();
      await owner.submit("/admin/features/logistics", { enabled: "true" });
      const editor = createApp(
        inProcess,
        (await createTestEditorSession()).cookie,
      );
      const ownerCsrf = await formToken(owner);
      const editorCsrf = await testCsrfToken();

      const staffOnlyGets = [
        "/admin/stock/allocations/1/mark-lost",
        "/admin/stock/items/1/images",
        "/admin/attendees/1/stock",
      ];
      for (const path of staffOnlyGets) {
        expect([path, (await owner.get(path)).status]).toEqual([path, 404]);
        expect([path, (await editor.get(path)).status]).toEqual([path, 403]);
      }
      expect((await owner.get("/admin/listing/1/stock")).status).toBe(404);

      const postPaths = [
        "/admin/stock/allocations/1/mark-lost",
        "/admin/stock/items/1/note",
        "/admin/stock/items/1/images",
        "/admin/stock/items/1/images/upload",
        "/admin/stock/items/1/images/1/move-before",
        "/admin/attendees/1/stock/allocate",
        "/admin/listing/1/stock",
        "/admin/listing/1/stock/pools",
        "/admin/deliveries/stock",
      ];
      for (const path of postPaths) {
        expect([
          path,
          (await owner.postRaw(path, { csrfToken: ownerCsrf })).status,
        ]).toEqual([path, 404]);
        expect([
          path,
          (await editor.postRaw(path, { csrfToken: editorCsrf })).status,
        ]).toEqual([path, 403]);
      }
    });
  },
);
