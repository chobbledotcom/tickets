import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type App,
  createApp,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import { openApi } from "#test/blackbox/seed.ts";
import { boxText, followed, loggedIn } from "#test/blackbox/settings.ts";
import {
  addPool,
  batchTransitionFields,
  deliveryRoom,
  linkPoolListing,
  markDone,
  openDeliveryBase,
  pressStock,
  SAT,
  SHEET,
  SUN,
  today,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { LIST } from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAgentSession } from "#test-utils/session.ts";

const postDriverStock = (
  driver: App,
  sheet: Page,
  fields: Record<string, string>,
) =>
  driver.postRaw(`${SHEET}/stock`, {
    csrfToken: boxText(sheet.html, "csrfToken"),
    ...fields,
  });

describeWithEnv(
  "blackbox > stock allocations UI and deliveries",
  { db: true },
  () => {
    it("reserves and returns stock from the correct attendee's Stock tab", async () => {
      const room = await deliveryRoom("Bell Tent Package", "Van Alpha");
      const { api, app } = room;
      const pool = await addPool(api, "Bell Tents");
      await linkPoolListing(api, pool.id, room.daily.id);
      const tent = await room.unit("TENT-01", { pool_id: pool.id });
      const spare = await room.bulk("PEG-SET", 6);
      const kitBox = await room.unit("KIT-BOX");
      const pegBag = await room.unit("PEG-BAG", { item_kind: "accessory" });
      await room.requireAccessory(kitBox, pegBag);
      const alice = await room.book("Alice UI", SAT);
      const bob = await room.book("Bob UI", SUN);
      await room.assign(alice);
      const tab = () => app.get(`${alice.path}/stock`);
      const stock = await tab();
      const reserve = t("stock.allocation.reserve_action");
      const checkOutNow = t("stock.allocation.checkout_now_action");
      expect(stock.status).toBe(200);
      expectIncludesAll(stock.html, [
        "Bell Tents",
        "TENT-01",
        "PEG-SET",
        "Van Alpha",
        reserve,
        checkOutNow,
      ]);
      expect(stock.html).toMatch(
        /<input\b[^>]*name="includeKit"[^>]*\bchecked\b|<input\b[^>]*\bchecked\b[^>]*name="includeKit"/,
      );
      const stockItemId = String(tent.id);
      const tampered = await pressStock(app, stock, reserve, {
        listingAttendeeId: String(bob.listingAttendeeId),
        stockItemId,
      });
      expect(tampered.status).toBe(400);
      expect(tampered.html).toContain(
        t("stock.allocation.error.booking_missing"),
      );
      expect(await room.list()).toEqual([]);
      const reserved = await pressStock(app, stock, reserve, { stockItemId });
      expect(reserved.status).toBe(302);
      const direct = await pressStock(app, await tab(), checkOutNow, {
        quantity: "2",
        stockItemId: String(spare.id),
      });
      expect(direct.status).toBe(302);

      await room.itemEvent(tent, "start_maintenance");
      for (const path of [alice.path, `${alice.path}/logistics`]) {
        expectIncludesAll((await app.get(path)).html, [
          "TENT-01",
          "PEG-SET",
          t("stock.item_status.maintenance"),
        ]);
      }
      await room.itemEvent(tent, "finish_maintenance");
      const overview = await app.get(`${LIST}/${tent.id}`);
      expectIncludesAll(overview.html, [
        "Bell Tents",
        "Alice UI",
        t("stock.allocation.heading"),
      ]);
      expect(overview.html).not.toContain('value="release"');

      const checkOut = await pressStock(
        app,
        await tab(),
        t("stock.allocation.event.check_out"),
        {},
        ["allocationId"],
      );
      expect(checkOut.status).toBe(302);
      expect((await room.current(tent)).status).toBe("checked_out");
      const returned = await pressStock(
        app,
        await tab(),
        t("stock.allocation.return_all", { count: 2 }),
      );
      expect(returned.status).toBe(302);
      expect((await room.current(tent)).status).toBe("available");
      expect((await room.list()).map((row) => row.status)).toEqual([
        "returned",
        "returned",
      ]);

      const kitAssigned = await pressStock(
        app,
        await app.get(`${bob.path}/stock`),
        reserve,
        { includeKit: "1", stockItemId: String(kitBox.id) },
      );
      expect(kitAssigned.status).toBe(302);
      expect(
        (await room.list(`?listing_attendee_id=${bob.listingAttendeeId}`))
          .map((row) => row.stock_item_id)
          .toSorted((a, b) => a - b),
      ).toEqual([kitBox.id, pegBag.id]);
    });

    it("limits stock actions to the driver's deliveries", async () => {
      const room = await deliveryRoom("Sound Delivery", "Van 1");
      const { app, driver } = room;
      const date = today();
      const settings = await app.get("/admin/logistics/run-sheet");
      expect(settings.status).toBe(200);
      expectIncludesAll(settings.html, [
        "booking.stock",
        "booking.stock_skus",
        "booking.stock_bulk_form",
      ]);

      const speaker = await room.unit("SPK-01");
      const other = await room.unit("SPK-02");
      const cables = await room.bulk("CBL-RUN", 8);
      const job = await room.book("Today Customer", date);
      await room.assign(job);
      await room.reserve(job, speaker);
      await room.reserve(job, cables, 3);
      const second = await room.book("Other Van Customer", date);
      await room.assign(second, await room.addVan("Van 2"));
      const otherHold = await room.reserve(second, other);

      const sheet = await driver.get(SHEET);
      expect(sheet.status).toBe(200);
      const checkout = t("stock.allocation.checkout_all", { count: 2 });
      expectIncludesAll(sheet.html, ["SPK-01", "CBL-RUN", "B1", checkout]);
      for (const hidden of ["SPK-02", "/admin/stock/", "/admin/attendees/"]) {
        expect(sheet.html).not.toContain(hidden);
      }
      const action = `${SHEET}/stock`;
      expect((await pressStock(driver, sheet, checkout)).status).toBe(302);
      expect((await room.current(speaker)).status).toBe("checked_out");

      const out = await driver.get(SHEET);
      const returnAll = t("stock.allocation.return_all", { count: 2 });
      expect(out.html).toContain(returnAll);
      expect((await markDone(driver, out)).status).toBe(302);
      expect((await room.current(speaker)).status).toBe("checked_out");
      const checked = await room.list(
        `?attendee_id=${job.attendeeId}&status=checked_out`,
      );
      const own = requireValue(
        checked.find((row) => row.stock_item_id === speaker.id),
        "The driver has no speaker.",
      );
      for (const [row, event, day, message, item, status] of [
        [otherHold, "check_out", date, "not_yours", other, "reserved"],
        [
          { id: 999999, revision: 1 },
          "check_out",
          date,
          "not_yours",
          other,
          "reserved",
        ],
        [own, "cancel", date, "not_yours", speaker, "checked_out"],
        [own, "mark_lost", date, "invalid_request", speaker, "checked_out"],
        [
          own,
          "return",
          addDays(date, 5),
          "invalid_request",
          speaker,
          "checked_out",
        ],
      ] as const) {
        const denied = await driver.submitPage(
          out,
          action,
          batchTransitionFields(event, [row], {
            date: day,
            targetLocation:
              event === "return"
                ? JSON.stringify([row.id, room.bin.id, room.bin.path])
                : null,
          }),
        );
        expect((await followed(driver, denied)).html).toContain(
          t(`deliveries.${message}`),
        );
        expect((await room.current(item)).status).toBe(status);
      }
      expect((await pressStock(driver, out, returnAll)).status).toBe(302);
      expect((await room.current(speaker)).status).toBe("available");
      expect(
        (await room.list(`?attendee_id=${job.attendeeId}`)).map(
          (row) => row.status,
        ),
      ).toEqual(["returned", "returned"]);
    });

    it("restricts drop-off and collection drivers to their own leg actions and buttons", async () => {
      const room = await deliveryRoom("Split Leg Hire", "Dropoff Van");
      const { app, driver: dropoffDriver } = room;
      const collectVanId = await room.addVan("Collect Van");
      const collectSession = await createTestAgentSession({
        agentIds: [collectVanId],
        token: "collect-driver-token",
        username: "collect-driver",
      });
      const collectDriver = createApp(inProcess, collectSession.cookie);
      const date = today();
      const speaker = await room.unit("LEG-01");
      const job = await room.book("Split Customer", date);
      const assigned = await app.submit(`${job.path}/logistics`, {
        logisticsEnd: String(collectVanId),
        logisticsEndTime: "18:00",
        logisticsStart: String(room.vanId),
        logisticsStartTime: "09:00",
      });
      expect(assigned.status).toBe(302);
      const hold = await room.reserve(job, speaker);

      // Collection driver cannot check out reserved stock and sees no Check out button.
      const collectSheetBefore = await collectDriver.get(SHEET);
      expect(collectSheetBefore.html).not.toContain('value="check_out"');
      const wrongCheckout = await postDriverStock(
        collectDriver,
        collectSheetBefore,
        {
          allocationId: String(hold.id),
          date,
          event: "check_out",
          revision: String(hold.revision),
        },
      );
      expect((await followed(collectDriver, wrongCheckout)).html).toContain(
        t("deliveries.not_yours"),
      );

      // Drop-off driver checks out, then sees no Return button and cannot return it.
      const dropSheetBefore = await dropoffDriver.get(SHEET);
      expect(dropSheetBefore.html).toContain('value="check_out"');
      expect(
        (
          await pressStock(
            dropoffDriver,
            dropSheetBefore,
            t("stock.allocation.event.check_out"),
          )
        ).status,
      ).toBe(302);
      const [checkedOut] = await room.list(
        `?attendee_id=${job.attendeeId}&status=checked_out`,
      );
      const checked = requireValue(checkedOut, "Expected checked_out row");
      const dropSheetAfter = await dropoffDriver.get(SHEET);
      expect(dropSheetAfter.html).not.toContain('value="return"');
      const wrongReturn = await postDriverStock(dropoffDriver, dropSheetAfter, {
        allocationId: String(checked.id),
        date,
        event: "return",
        expectedLocationId: String(room.bin.id),
        expectedLocationPath: room.bin.path,
        revision: String(checked.revision),
      });
      expect((await followed(dropoffDriver, wrongReturn)).html).toContain(
        t("deliveries.not_yours"),
      );
      expect((await room.current(speaker)).status).toBe("checked_out");

      // Collection driver sees Return and completes the return.
      const collectSheetAfter = await collectDriver.get(SHEET);
      expect(collectSheetAfter.html).toContain('value="return"');
      expect(
        (
          await pressStock(
            collectDriver,
            collectSheetAfter,
            t("stock.allocation.event.return"),
          )
        ).status,
      ).toBe(302);
      expect((await room.current(speaker)).status).toBe("available");
    });

    it("returns 404 on driver stock transitions when warehouse is off", async () => {
      const app = await loggedIn();
      const api = await openApi(app);
      const delivery = await openDeliveryBase(
        app,
        api,
        "No Warehouse Delivery",
        "Van Off",
      );
      const date = today();
      await delivery.assign(
        await delivery.order("No Warehouse Customer", date),
      );
      const sheet = await delivery.driver.get(SHEET);
      expect(sheet.status).toBe(200);
      expect(sheet.html).not.toContain(`${SHEET}/stock`);
      const offPost = await postDriverStock(delivery.driver, sheet, {
        allocationId: "1",
        date,
        event: "check_out",
        revision: "1",
      });
      expect(offPost.status).toBe(404);
    });
  },
);
