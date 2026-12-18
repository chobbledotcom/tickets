import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { stockAllocationApi } from "#shared/admin-api-stock-allocations.ts";
import { expectJson } from "#test/blackbox/api.ts";
import { type App, createApp, type Page } from "#test/blackbox/driver.ts";
import { boxText, followTo } from "#test/blackbox/settings.ts";
import {
  deliveryRoom,
  hire,
  pressStock,
  SAT,
  SHEET,
  SUN,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { LIST } from "#test/blackbox/stock/items.ts";
import {
  addLocation,
  addMovableShelf,
  changeLocation,
} from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { selectForm } from "#test-utils/test-browser/pressing.ts";

const moveTo = (
  api: Awaited<ReturnType<typeof hire>>["api"],
  itemId: number,
  locationId: number,
  revision: number,
) =>
  api.post(`/api/admin/stock-items/${itemId}/move`, {
    location_id: locationId,
    revision,
  });

describeWithEnv(
  "blackbox > stock returns, loss impact, and warehouse switch",
  { db: true },
  () => {
    it("requires a new Return review after a shelf moves or its code changes", async () => {
      using _clock = new FakeTime("2026-12-19T10:00:00.000Z");
      const room = await deliveryRoom("Shelf hire", "Shelf van");
      const { api, app, driver } = room;
      const { bin, moveShelf } = await addMovableShelf(api);
      const unit = await room.unit("SCREEN", { location_id: bin.id });
      const job = await room.book("Screen hire", SAT);
      await room.assign(job);
      const out = await room.checkOut(job, unit);
      const overview = `${LIST}/${unit.id}`;
      const stock = `${job.path}/stock`;
      const single = t("stock.allocation.event.return");
      const bulk = t("stock.allocation.return_all", { count: 2 });
      type Review = { client: App; label: string; page: Page; path: string };
      const pages = (page: string, label: string) => {
        const clients = [
          [app, page],
          [driver, SHEET],
        ] as const;
        return Promise.all(
          clients.map(
            async ([client, path]): Promise<Review> => ({
              client,
              label,
              page: await client.get(path),
              path,
            }),
          ),
        );
      };
      const refuseStale = async (
        forms: readonly Review[],
        before: string,
        after: string,
      ) => {
        for (const { client, label, page, path } of forms) {
          expect(selectForm(page, label, []).form.textContent).toContain(
            before,
          );
          const refused = await pressStock(client, page, label);
          const review = await followTo(
            client,
            refused,
            path,
            t("stock.allocation.error.return_destination_changed_detail", {
              path: after,
              sku: unit.sku,
            }),
            "error",
          );
          expect(selectForm(review, label, []).form.textContent).toContain(
            after,
          );
        }
      };
      const first = await pages(overview, single);
      const moved = await moveShelf();
      await refuseStale(first, bin.path, "WEST/S/B2");
      expect(await room.list()).toEqual([out]);

      const spare = await room.unit("STAND");
      await room.checkOut(job, spare);
      const bothOut = await room.list();
      const second = await pages(stock, bulk);
      expect(
        (
          await changeLocation(api, moved.id, {
            code: "NEW",
            revision: moved.revision,
          })
        ).status,
      ).toBe(200);
      await refuseStale(second, "WEST/S/B2", "WEST/NEW/B2");
      expect(await room.list()).toEqual(bothOut);
      expect(await room.current(unit)).toMatchObject({
        location_id: bin.id,
        status: "checked_out",
      });
      await pressStock(driver, await driver.get(SHEET), bulk);
      expect((await room.list()).map(({ status }) => status)).toEqual([
        "returned",
        "returned",
      ]);
    });

    it("separates bin on-hand, future picker availability, and edit total; reviews destination bin and flags return overloads", async () => {
      using _clock = new FakeTime("2026-12-16T10:00:00.000Z");
      const room = await hire("Cable Hire");
      const { api, app } = room;

      // 5 cables, each 1000g (1 kg). Small bin fits 2 cables (2000g max).
      const smallBin = await addLocation(api, ["bin", "SMALL"], {
        max_weight_g: 2000,
        name: "Small Cable Bin",
      });
      const cables = await room.bulk("CBL-5", 5, { weight_g: 1000 });
      const unmeasured = await room.bulk("CBL-UNK", 1);

      // 5-cable example (plan.txt): 3 checked out through Friday (2026-12-18..2026-12-19),
      // 2 remain on hand, 1 of those 2 reserved for Friday.
      const fri = "2026-12-18";
      const outOrder = await room.book("Out Order", fri);
      const resOrder = await room.book("Friday Reserve", fri);
      const checkOrder = await room.book("Friday Picker Check", fri);
      const outAlloc = await room.checkOut(outOrder, cables, 3);
      await room.reserve(resOrder, cables, 1);

      // Move the 2 on-hand cables into the small bin (fits 2000g exactly = 100%).
      const currentCables = await room.current(cables);
      const moved = await moveTo(
        api,
        cables.id,
        smallBin.id,
        currentCables.revision,
      );
      expect(moved.status).toBe(200);

      // Same facts give three distinct answers:
      // 1) Bin shows 2 on hand (not overloaded yet).
      const binBefore = await app.get(`/admin/stock/locations/${smallBin.id}`);
      expect(binBefore.status).toBe(200);
      expect(binBefore.html).toContain("2 total");
      expect(binBefore.html).not.toContain(t("stock.metrics.over_limit"));

      // 2) Friday's picker shows 1 free while the 3 remain out through Friday.
      const pickerPage = await app.get(`${checkOrder.path}/stock`);
      expect(pickerPage.html).toContain(
        t("stock.allocation.free_qty", { count: 1 }),
      );

      // 3) Edit form still shows a total of 5.
      const editPage = await app.get(`/admin/stock/items/${cables.id}/edit`);
      expect(boxText(editPage.html, "quantity")).toBe("5");

      // Attendee Stock tab shows the named destination bin beside Return and
      // binds expectedLocationId so a bin change before Return forces review.
      const outStockBefore = await app.get(`${outOrder.path}/stock`);
      expect(outStockBefore.html).toContain(smallBin.path);
      expect(boxText(outStockBefore.html, "expectedLocationId")).toBe(
        String(smallBin.id),
      );

      // Move cables to another bin before the stale Return click -> refused with refresh!
      const otherBin = await addLocation(api, ["bin", "ALT"], {
        name: "Alt Bin",
      });
      const afterMove1 = await room.current(cables);
      expect(
        (await moveTo(api, cables.id, otherBin.id, afterMove1.revision)).status,
      ).toBe(200);
      const staleReturn = await pressStock(
        app,
        outStockBefore,
        t("stock.allocation.event.return"),
      );
      expect(staleReturn.status).toBe(302);
      const refreshedAfterDrift = await followTo(
        app,
        staleReturn,
        `${outOrder.path}/stock`,
        otherBin.path,
        "error",
      );
      expect(boxText(refreshedAfterDrift.html, "expectedLocationId")).toBe(
        String(otherBin.id),
      );
      // Allocation is STILL checked out (stale return wrote nothing).
      expect(
        (await room.list(`?attendee_id=${outOrder.attendeeId}`))[0]?.status,
      ).toBe("checked_out");

      // Move back to smallBin, then return the 3 checked-out cables via API & UI check:
      const afterMove2 = await room.current(cables);
      expect(
        (await moveTo(api, cables.id, smallBin.id, afterMove2.revision)).status,
      ).toBe(200);

      // Also check unknown measurements: returning an unmeasured item to smallBin
      // does NOT create a fake overload when known weight (2000g) <= limit (2000g).
      const unkOrder = await room.book("Unmeasured Loan", fri);
      const unkCur = await room.current(unmeasured);
      expect(
        (await moveTo(api, unmeasured.id, smallBin.id, unkCur.revision)).status,
      ).toBe(200);
      const unkAlloc = await room.checkOut(unkOrder, unmeasured, 1);
      const unkReturnRes = await room.transition(unkAlloc, "return");
      const unkBody = expectJson(
        unkReturnRes,
        200,
        stockAllocationApi.custom.transition.responseSchema,
      );
      expect(unkBody.location_overloads ?? []).toEqual([]);

      // Now return the 3 measured cables into smallBin (2 + 3 = 5 cables = 5000g > 2000g):
      // succeeds with location_overloads carrying LocationCapacitySchema (NOT a 409 refusal!).
      const outStockLive = await app.get(`${outOrder.path}/stock`);
      expect(boxText(outStockLive.html, "expectedLocationId")).toBe(
        String(smallBin.id),
      );
      const returnedPage = await pressStock(
        app,
        outStockLive,
        t("stock.allocation.event.return"),
      );
      expect(returnedPage.status).toBe(302);
      const afterReturnStock = await followTo(
        app,
        returnedPage,
        `${outOrder.path}/stock`,
        smallBin.path,
      );
      expect(afterReturnStock.html).toContain(
        t("stock.allocation.warning.return_overload_unmeasured", {
          details: "weight 5 kg of 2 kg",
          path: smallBin.path,
          unmeasured: 1,
        }),
      );
      expect(afterReturnStock.html).toContain(
        `href="/admin/stock/locations/${smallBin.id}">${t("stock.metrics.over_limit")}: ${smallBin.path}</a>`,
      );

      // Bin page now shows 5 cables on hand (plus 1 unmeasured = 6 total), Over limit,
      // unknown measurement kept distinct, and offers a Move action!
      const binAfter = await app.get(`/admin/stock/locations/${smallBin.id}`);
      expectIncludesAll(binAfter.html, [
        t("stock.metrics.over_limit"),
        t("stock.metrics.missing_weight", { count: 1 }),
        t("stock.location.move_stock"),
      ]);
      expect(outAlloc.id).toBeGreaterThan(0);
    });

    it("keeps the return message but omits links for invalid locations", async () => {
      const room = await hire("Return locations");
      const item = await room.unit("RETURN-01");
      const payload = JSON.stringify({
        m: "Return recorded",
        r: JSON.stringify([[0, "Invalid shelf"]]),
        t: "s",
      });
      const visitor = createApp(
        room.app.target,
        `${room.app.cookieHeader()}; flash_return=${encodeURIComponent(payload)}`,
      );
      const page = await visitor.get(`${LIST}/${item.id}?flash=return`);
      expect(page.html).toContain("Return recorded");
      expect(page.html).not.toContain("Invalid shelf");
      expect(page.html).not.toContain("/admin/stock/locations/0");
    });

    it("computes mark-lost impact from today onwards, separates past from future, and refreshes stale preview", async () => {
      using _clock = new FakeTime("2026-12-16T10:00:00.000Z");
      const room = await hire("Batch Cables");
      const { app } = room;
      const cables = await room.bulk("CBL-LOSS", 5);

      const pastDay = "2026-12-14";
      const futureDay = SAT; // 2026-12-19
      const currentOrder = await room.book("Current Loan", "2026-12-16");
      const pastOrder = await room.book("Past Unresolved", pastDay);
      const futureOrder = await room.book("Future Hire", futureDay);

      // 3 cables out today, 5 reserved in the past (would create fake deficit of 3 if all-time!),
      // and 4 reserved in the future (actual upcoming deficit after losing 3 = 4 - 2 = 2).
      const loan = await room.checkOut(currentOrder, cables, 3);
      await room.reserve(pastOrder, cables, 5);
      await room.reserve(futureOrder, cables, 4);

      // Confirmation page shows before/after impact, separates past unresolved from
      // upcoming shortage on Saturday, and carries a preview token.
      const confirmUrl = `/admin/stock/allocations/${loan.id}/mark-lost`;
      const confirm1 = await app.get(confirmUrl);
      expect(confirm1.status).toBe(200);
      expectIncludesAll(confirm1.html, [
        "Saturday 19 December 2026",
        "Past Unresolved",
        "Future Hire",
      ]);
      const token1 = boxText(confirm1.html, "previewToken");
      expect(token1.length).toBeGreaterThan(5);

      // Another upcoming reservation lands BEFORE confirmation -> POST refreshes preview with 409!
      const extraOrder = await room.book("Late Addition", SUN);
      await room.reserve(extraOrder, cables, 3);
      const staleConfirm = await app.submitPage(confirm1, confirmUrl, {});
      expect(staleConfirm.status).toBe(409);
      expectIncludesAll(staleConfirm.html, [
        "Sunday 20 December 2026",
        "Late Addition",
      ]);
      expect(boxText(staleConfirm.html, "previewToken")).not.toBe(token1);
      // Loan is STILL checked out (no destructive write happened on stale preview).
      expect(
        (await room.list(`?attendee_id=${currentOrder.attendeeId}`))[0]?.status,
      ).toBe("checked_out");

      // Confirming the refreshed preview commits loss and warns ONLY about upcoming deficit (2, not 3 from past!).
      const confirmed = await app.submitPage(staleConfirm, confirmUrl, {});
      expect(confirmed.status).toBe(302);
      await followTo(
        app,
        confirmed,
        `/admin/stock/items/${cables.id}`,
        t("stock.allocation.warning.bulk_future_shortage", {
          count: 2,
          sku: cables.sku,
        }),
      );
    });

    it("blocks Warehouse disable while active assignments remain, lists affected orders, allows disable after return, and guards hidden stock", async () => {
      using _clock = new FakeTime("2026-12-16T10:00:00.000Z");
      const room = await hire("Switch Tent");
      const { api, app } = room;
      const tent = await room.unit("TENT-SW");
      const alice = await room.book("Alice Switch", SAT);
      const alloc = await room.checkOut(alice, tent);

      // While active assignment exists: /admin/features/warehouse blocks disable
      // and shows the affected order needing attention.
      const featBefore = await app.get("/admin/features/warehouse");
      expect(featBefore.status).toBe(200);
      expectIncludesAll(featBefore.html, [
        "Alice Switch",
        `${alice.path}/stock`,
      ]);

      const blockedOff = await app.postRaw("/admin/features/warehouse", {
        csrfToken: boxText(
          (await app.get("/admin/features/site")).html,
          "csrfToken",
        ),
        enabled: "false",
      });
      expect(blockedOff.status).toBe(302);
      const stillOn = await app.get("/admin/features/warehouse");
      expect(stillOn.html).toContain("Alice Switch");

      // Return the last active assignment -> stock items & locations STILL exist,
      // yet Warehouse can now be switched OFF cleanly!
      await room.move(alloc, "return");
      const featAfterReturn = await app.get("/admin/features/warehouse");
      expect(featAfterReturn.status).toBe(200);
      const turnedOff = await app.submitPage(
        featAfterReturn,
        "/admin/features/warehouse",
        { enabled: null },
      );
      expect(turnedOff.status).toBe(302);
      const featOff = await followTo(
        app,
        turnedOff,
        "/admin/features/warehouse",
        t("features.disabled_success", {
          feature: t("features.warehouse.name"),
        }),
      );
      expect(featOff.html).not.toContain('href="/admin/stock/items"');

      // Adding another stock item while Warehouse is off is blocked at API (403).
      const blockedItem = await api.post("/api/admin/stock-items", {
        location_id: room.bin.id,
        name: "Should Fail",
        sku: "OFF-1",
      });
      expect(blockedItem.status).toBe(403);
      expect(tent.id).toBeGreaterThan(0);
    });
  },
);
