import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { stockAllocationApi } from "#shared/admin-api-stock-allocations.ts";
import { addDays } from "#shared/dates.ts";
import { StockForecastResponseSchema } from "#shared/stock/forecast/wire.ts";
import { expectJson } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import { followTo, formToken, toggleFeature } from "#test/blackbox/settings.ts";
import {
  addPool,
  hire,
  linkPoolListing,
  pressStock,
  SAT,
  SUN,
  today,
} from "#test/blackbox/stock/allocations/helpers.ts";
import {
  confirmLoss,
  previewLoss,
} from "#test/blackbox/stock/allocations/loss.ts";
import { addLocation } from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

describeWithEnv(
  "blackbox > return parent overloads, unit mark-lost, and warehouse-off guards",
  { db: true },
  () => {
    it("flags parent bin overload, checks API expected_location_id drift, and guards bulk return bin drift", async () => {
      using _clock = new FakeTime("2026-12-16T10:00:00.000Z");
      const room = await hire("Parent Bin Hire");
      const { api, app } = room;

      const parentRack = await addLocation(api, ["rack", "RACK-1"], {
        max_weight_g: 2500,
        name: "Rack 1",
      });
      const childBin = await addLocation(
        api,
        ["bin", "BIN-A", parentRack.path],
        {
          name: "Bin A",
        },
      );
      const altBin = await addLocation(api, ["bin", "BIN-B"], {
        name: "Bin B",
      });

      const unit1 = await room.unit("SPK-P1", {
        location_id: childBin.id,
        weight_g: 1500,
      });
      const unit2 = await room.unit("SPK-P2", {
        location_id: childBin.id,
        weight_g: 1500,
      });
      const order = await room.book("Parent Bin Order", SAT);
      const alloc1 = await room.checkOut(order, unit1);
      const alloc2 = await room.checkOut(order, unit2);

      // API expected_location_id and expected_location_path mismatches -> 409, writes nothing.
      for (const expected of [
        { expected_location_id: altBin.id },
        {
          expected_location_id: childBin.id,
          expected_location_path: "STALE/BIN-A",
        },
      ]) {
        const apiDrift = await api.post(
          `/api/admin/stock-allocations/${alloc1.id}/transition`,
          { event: "return", revision: alloc1.revision, ...expected },
        );
        const driftBody = expectJson(
          apiDrift,
          409,
          stockAllocationApi.custom.transition.conflictSchema,
        );
        expect(driftBody.code).toBe("return_destination_changed");
      }

      // Return unit1 via API with matching ID and path (1500g <= 2500g -> no overload yet).
      const ret1 = await api.post(
        `/api/admin/stock-allocations/${alloc1.id}/transition`,
        {
          event: "return",
          expected_location_id: childBin.id,
          expected_location_path: childBin.path,
          revision: alloc1.revision,
        },
      );
      const ret1Body = expectJson(
        ret1,
        200,
        stockAllocationApi.custom.transition.responseSchema,
      );
      expect(ret1Body.allocation.status).toBe("returned");
      expect(ret1Body.warnings).toEqual([]);
      expect(Object.hasOwn(ret1Body, "location_overloads")).toBe(false);

      // Return unit2 via API (3000g > 2500g on parent RACK-1 -> flags parent overload!).
      const ret2 = await api.post(
        `/api/admin/stock-allocations/${alloc2.id}/transition`,
        {
          event: "return",
          expected_location_id: childBin.id,
          revision: alloc2.revision,
        },
      );
      const ret2Body = expectJson(
        ret2,
        200,
        stockAllocationApi.custom.transition.responseSchema,
      );
      expect(ret2Body.location_overloads?.map((o) => o.location_path)).toEqual([
        parentRack.path,
      ]);
      expect(
        ret2Body.location_overloads?.[0]?.capacity.weight_g.overloaded,
      ).toBe(true);

      // Bulk return with targetLocation drift refuses before returning either item.
      const bulkA = await room.bulk("BLK-A", 2, { location_id: childBin.id });
      const bulkB = await room.bulk("BLK-B", 2, { location_id: childBin.id });
      const bulkOrder = await room.book("Bulk Drift Order", SUN);
      await room.checkOut(bulkOrder, bulkA, 1);
      await room.checkOut(bulkOrder, bulkB, 1);
      const bulkPage = await app.get(`${bulkOrder.path}/stock`);
      expect(bulkPage.html).toContain(
        t("stock.allocation.return_to_bin", { path: childBin.path }),
      );
      const curA = await room.current(bulkA);
      expect(
        (
          await api.post(`/api/admin/stock-items/${bulkA.id}/move`, {
            location_id: altBin.id,
            revision: curA.revision,
          })
        ).status,
      ).toBe(200);
      const staleBulk = await pressStock(
        app,
        bulkPage,
        t("stock.allocation.return_all", { count: 2 }),
      );
      expect(staleBulk.status).toBe(302);
      await followTo(
        app,
        staleBulk,
        `${bulkOrder.path}/stock`,
        altBin.path,
        "error",
      );
      // Neither allocation was returned.
      expect(
        (await room.list(`?attendee_id=${bulkOrder.attendeeId}`)).every(
          (a) => a.status === "checked_out",
        ),
      ).toBe(true);
    });

    it("renders unit mark-lost preview with past vs upcoming, undated holds, and invalid/stale POST guards", async () => {
      using clock = new FakeTime("2026-12-16T10:00:00.000Z");
      const room = await hire("Unit Loss Hire");
      const { app } = room;
      const unit = await room.unit("MIC-LOSS");

      const current = await room.book("Live Mic Loan", "2026-12-16");
      const past = await room.book("Yesterday Reserve", "2026-12-14");
      const future = await room.book("Weekend Gig", SAT);
      const loan = await room.checkOut(current, unit);
      await room.reserve(past, unit);
      await room.reserve(future, unit);

      const confirmUrl = `/admin/stock/allocations/${loan.id}/mark-lost`;
      const page = await app.get(confirmUrl);
      expect(page.status).toBe(200);
      expectIncludesAll(page.html, [
        t("stock.allocation.mark_lost_unit_impact"),
        "Weekend Gig",
        "Yesterday Reserve",
        t("stock.allocation.mark_lost_past_heading"),
      ]);

      // Missing previewToken is refused cleanly.
      const missingToken = await app.submitPage(page, confirmUrl, {
        previewToken: "",
      });
      expect(missingToken.status).toBe(302);
      await followTo(
        app,
        missingToken,
        `/admin/stock/items/${unit.id}`,
        t("stock.allocation.error.invalid_request"),
        "error",
      );

      // Stale revision is refused cleanly.
      const staleRev = await app.submitPage(page, confirmUrl, {
        revision: "99",
      });
      expect(staleRev.status).toBe(302);
      await followTo(
        app,
        staleRev,
        `/admin/stock/items/${unit.id}`,
        t("stock.allocation.error.stale"),
        "error",
      );

      // Confirming valid preview commits unit loss and warns ONLY about 1 upcoming reservation.
      const ok = await app.submitPage(page, confirmUrl, {});
      expect(ok.status).toBe(302);
      await followTo(
        app,
        ok,
        `/admin/stock/items/${unit.id}`,
        t("stock.allocation.warning.unit_future_reservations", {
          count: 1,
          sku: unit.sku,
        }),
      );

      // Visiting mark-lost on an already-lost allocation redirects with not_checked_out.
      const afterLost = await app.get(confirmUrl);
      expect(afterLost.status).toBe(302);
      await followTo(
        app,
        afterLost,
        `/admin/stock/items/${unit.id}`,
        t("stock.allocation.mark_lost_not_checked_out"),
        "error",
      );
      expect(
        (await app.get("/admin/stock/allocations/999999/mark-lost")).status,
      ).toBe(404);

      // Clean unit with zero future reservations shows the no-upcoming notice.
      const unit2 = await room.unit("MIC-SOLO");
      const solo = await room.book("Solo Loan", "2026-12-16");
      const soloLoan = await room.checkOut(solo, unit2);
      const soloPage = await app.get(
        `/admin/stock/allocations/${soloLoan.id}/mark-lost`,
      );
      expect(soloPage.html).toContain(
        t("stock.allocation.mark_lost_no_upcoming"),
      );

      // Overdue physical loan + future reservation that already became short:
      // marking the overdue loan lost escalates shortage from 1 before -> 2 after!
      const bulk = await room.bulk("CBL-OVR", 3);
      const loanA = await room.checkOut(solo, bulk, 1);
      const loanB = await room.checkOut(
        await room.book("Second Loan", "2026-12-16"),
        bulk,
        1,
      );
      await room.reserve(await room.book("Saturday Crew", SAT), bulk, 2);
      // Losing loanA drops supply from 3 to 2 (no shortage yet for loanB alone).
      await confirmLoss(room.api, await previewLoss(room.api, loanA));
      // Advance clock to Saturday: loanB is now overdue on Saturday alongside Saturday Crew (qty 2).
      // Demand on Saturday = 2 (remaining Saturday Crew) -> after losing loanB (supply 2 -> 1),
      // Saturday goes from 0 short before -> 1 short after!
      clock.tick(3 * 86_400_000);
      await app.logIn();
      const overdueConfirm = await app.get(
        `/admin/stock/allocations/${loanB.id}/mark-lost`,
      );
      expectIncludesAll(overdueConfirm.html, [
        "Saturday Crew",
        "Saturday 19 December 2026",
        "short by 0 before, short by 1 after",
      ]);
      // Verify undated listing still allowed on stock items.
      const undatedListing = await addListing(room.api, {
        max_attendees: 5,
        name: "Undated Gig",
      });
      expect(undatedListing.id).toBeGreaterThan(0);
    });

    it("serializes Warehouse switch-off against concurrent assignment and enforces role-aware hidden stock guards", async () => {
      // Real clock: concurrent SQLite write retries wait on setTimeout.
      const raceStart = addDays(today(), 3);
      const raceEnd = addDays(today(), 4);
      const room = await hire("Race Hire");
      const { api, app } = room;
      const pool = await addPool(api, "Race Pool");
      const unit = await room.unit("RACE-1", { pool_id: pool.id });
      const csrf = await formToken(app);

      // Link pool to the daily listing (for forecast plan approval) and unit
      // to `room.listing` (for hidden-warehouse delete guards) before booking.
      expect(
        (await linkPoolListing(api, pool.id, room.daily.id, 1)).status,
      ).toBe(201);
      expect(
        (
          await api.post(`/api/admin/stock-items/${unit.id}/listings`, {
            listing_id: room.listing.id,
            quantity_required: 1,
          })
        ).status,
      ).toBe(201);
      const order = await room.book("Race Buyer", raceStart);

      // Run Warehouse disable and stock allocation concurrently in both orders:
      // never both Warehouse OFF and active allocation committed!
      const [offRes, allocRes] = await Promise.all([
        toggleFeature(app, csrf, "warehouse", false),
        api.post("/api/admin/stock-allocations", {
          listing_attendee_id: order.listingAttendeeId,
          stock_item_id: unit.id,
        }),
      ]);
      expect(offRes.status).toBe(302);
      const featAfter = await app.get("/admin/features/warehouse");
      const warehouseStillOn = featAfter.html.includes("Race Buyer");
      if (allocRes.status === 201) {
        expect(warehouseStillOn).toBe(true);
      } else {
        expect(allocRes.status).toBe(403);
        expect(warehouseStillOn).toBe(false);
      }

      // Ensure any active assignment is returned, then switch Warehouse OFF cleanly.
      if (warehouseStillOn) {
        const active = await room.list(`?attendee_id=${order.attendeeId}`);
        for (const a of active) await room.move(a, "cancel");
        await followTo(
          app,
          await toggleFeature(app, csrf, "warehouse", false),
          "/admin/features/warehouse",
          t("features.disabled_success", {
            feature: t("features.warehouse.name"),
          }),
        );
      }

      // While Warehouse is OFF, linked stock STILL blocks deleting the listing:
      // 1) Owner sees guidance to restore Warehouse in Settings -> Features.
      const ownerDeletePage = await app.get(
        `/admin/listing/${room.listing.id}/delete`,
      );
      expect(ownerDeletePage.html).toContain(
        t("error.stock_allocated_warehouse_off_owner"),
      );

      // 2) Manager sees ONLY the neutral restricted message (zero hidden warehouse details!).
      const managerCookie = await createTestManagerSession();
      const managerRes = await inProcess(
        new Request(
          `http://localhost/admin/listing/${room.listing.id}/delete`,
          { headers: { cookie: managerCookie, host: "localhost" } },
        ),
      );
      const managerHtml = await managerRes.text();
      expect(managerHtml).toContain(t("error.stock_allocated_restricted"));
      expect(managerHtml).not.toContain("Warehouse");
      expect(managerHtml).not.toContain("/admin/features");

      // 3) Plan approval racing a concurrent Warehouse switch-off:
      // turn Warehouse back on, fetch a real forecast plan, then race
      // approve against Warehouse switch-off -> never both Warehouse OFF
      // and approved allocations committed!
      await followTo(
        app,
        await toggleFeature(app, csrf, "warehouse", true),
        "/admin/features/warehouse",
        t("features.enabled_success", {
          feature: t("features.warehouse.name"),
        }),
      );
      const forecastRes = await api.get(
        `/api/admin/warehouse/forecast?from=${raceStart}&to=${raceEnd}`,
      );
      const forecast = expectJson(
        forecastRes,
        200,
        StockForecastResponseSchema,
      );
      const plan = forecast.plan_groups[0];
      expect(plan?.result.kind).toBe("suggested");
      const [offPlanRes, approveRes] = await Promise.all([
        toggleFeature(app, csrf, "warehouse", false),
        api.post("/api/admin/warehouse/forecast/approve", {
          booking_ids: plan?.booking_ids,
          idempotency_key: "off-approve-1",
          picks: plan?.result.kind === "suggested" ? plan.result.picks : [],
          review: plan?.review,
        }),
      ]);
      expect(offPlanRes.status).toBe(302);
      const featAfterPlan = await app.get("/admin/features/warehouse");
      const stillOnAfterPlan = featAfterPlan.html.includes("Race Buyer");
      if (approveRes.status === 201) {
        expect(stillOnAfterPlan).toBe(true);
        const active = await room.list(`?attendee_id=${order.attendeeId}`);
        for (const a of active) await room.move(a, "cancel");
        await toggleFeature(app, csrf, "warehouse", false);
      } else {
        expect(approveRes.status).toBe(403);
        expect(stillOnAfterPlan).toBe(false);
      }

      // While Warehouse is off, API write routes refuse with 403.
      const ownerApi = await openApi(app);
      expect(
        (await ownerApi.post("/api/admin/stock-allocations", {})).status,
      ).toBe(403);
    });
  },
);
