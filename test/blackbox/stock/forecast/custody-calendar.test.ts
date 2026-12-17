/** Black-box regression tests for Slice B: physical custody and calendar alignment. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { boxText } from "#test/blackbox/settings.ts";
import {
  ALLOC_TRANSITION_HTML,
  allocationConflict,
  batchTransitionFields,
  deliveryRoom,
  hire,
  linkItemListing,
  readForecast,
  SHEET,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withSetting } from "#test-utils/settings.ts";

const TUE = parseDateStringOrThrow("2026-12-15", "tue");
const WED = parseDateStringOrThrow("2026-12-16", "wed");
const THU = parseDateStringOrThrow("2026-12-17", "thu");
const FRI = parseDateStringOrThrow("2026-12-18", "fri");
const SAT = parseDateStringOrThrow("2026-12-19", "sat");
const SUN = parseDateStringOrThrow("2026-12-20", "sun");

describeWithEnv(
  "blackbox > stock custody calendar alignment",
  { db: true },
  () => {
    it("counts a checkout without an order against future supply until check-in", async () => {
      using _clock = new FakeTime(`${THU}T10:00:00Z`);
      const room = await hire("Projector hire");
      const unit = await room.unit("PROJECTOR");
      await linkItemListing(room.api, unit.id, room.daily.id);
      await room.book("Alice", SUN);
      const sunday = async () => {
        const forecast = await readForecast(room.api, `?from=${SUN}&to=${SUN}`);
        return forecast.days[0]?.resources;
      };

      await room.itemEvent(unit, "check_out");
      expect(await sunday()).toMatchObject([
        { id: unit.id, needed: 1, shortage: 1, usable_supply: 0 },
      ]);
      await room.itemEvent(unit, "check_in");
      expect(await sunday()).toMatchObject([
        { id: unit.id, needed: 1, shortage: 0, usable_supply: 1 },
      ]);
    });

    it("refuses early checkout across direct, existing, kit, and driver paths and shows conflict day", async () => {
      using clock = new FakeTime(`${THU}T23:59:50.000Z`);
      const room = await deliveryRoom("Custody Sound", "Van One");
      const speaker = await room.unit("SPK-01", { name: "PA Speaker" });
      const cable = await room.unit("CBL-01", {
        item_kind: "accessory",
        name: "Power Cable",
      });
      const spareSpeaker = await room.unit("SPK-02", { name: "Spare PA" });
      await room.requireAccessory(spareSpeaker, cable);
      await linkItemListing(room.api, speaker.id, room.daily.id, 1);

      const bobFri = await room.book("Bob", FRI);
      const aliceSat = await room.book("Alice", SAT);

      // Bob holds SPK-01 and CBL-01 on Friday.
      await room.reserve(bobFri, speaker);
      await room.reserve(bobFri, cable);

      // Direct early checkout on Thursday for Saturday must be refused with Friday.
      expect(
        allocationConflict(
          await room.request(aliceSat, speaker, { status: "checked_out" }),
        ),
      ).toMatchObject({ code: "date_conflict", conflict_day: FRI });

      // Direct early checkout of a kit whose required cable is reserved on Friday must fail.
      expect(
        allocationConflict(
          await room.request(aliceSat, spareSpeaker, {
            include_kit: true,
            status: "checked_out",
          }),
        ),
      ).toMatchObject({
        blockers: [
          { conflict_day: FRI, reason: "date_conflict", sku: "CBL-01" },
        ],
        code: "kit_blocked",
      });

      // Reserving SPK-01 for Saturday is valid (adjacent to Friday).
      const aliceRes = await room.reserve(aliceSat, speaker);
      // Checking out that existing Saturday reservation early on Thursday must be refused with Friday.
      const earlyTransition = await room.transition(aliceRes, "check_out");
      expect(allocationConflict(earlyTransition)).toMatchObject({
        code: "date_conflict",
        conflict_day: FRI,
      });
      expect((await room.current(speaker)).status).toBe("reserved");

      // The Stock tab explains the refusal. A stale form must still fail.
      const alicePage = await room.app.get(`${aliceSat.path}/stock`);
      expect(alicePage.html).toContain(FRI);
      expect(alicePage.html).toContain(`href="${bobFri.path}/stock"`);
      expect(alicePage.html).not.toContain('value="check_out"');
      expect(alicePage.html).not.toContain(t("stock.handover.ready"));
      const target = {
        allocationId: String(aliceRes.id),
        event: "check_out",
        revision: String(aliceRes.revision),
      };
      const htmlRefused = await room.app.postRaw(ALLOC_TRANSITION_HTML, {
        ...target,
        csrfToken: boxText(alicePage.html, "csrfToken"),
        returnTo: `${aliceSat.path}/stock`,
      });
      expect(htmlRefused.status).toBe(302);
      const flashed = await room.app.get(
        htmlRefused.location ?? `${aliceSat.path}/stock`,
      );
      expect(flashed.html).toContain(FRI);
      expect((await room.current(speaker)).status).toBe("reserved");

      // Driver run-sheet action on Friday trying to check out tomorrow's (Saturday's) leg early
      // while Bob still holds Friday must also refuse and show Friday.
      await room.assign(aliceSat);
      clock.tick(20_000);
      const driverSheet = await room.driver.get(SHEET);
      expect(driverSheet.status).toBe(200);
      expect(driverSheet.html).toContain(FRI);
      expect(driverSheet.html).not.toContain(bobFri.path);
      expect(driverSheet.html).not.toContain('value="check_out"');
      expect(driverSheet.html).not.toContain(t("stock.handover.ready"));
      const driverRefused = await room.driver.postRaw(`${SHEET}/stock`, {
        ...target,
        csrfToken: boxText(driverSheet.html, "csrfToken"),
        date: SAT,
      });
      expect(driverRefused.status).toBe(302);
      const driverFlashed = await room.driver.get(
        driverRefused.location ?? SHEET,
      );
      expect(driverFlashed.html).toContain(FRI);
      expect((await room.current(speaker)).status).toBe("reserved");
    });

    it("reflects early loans and overdue loans in both Forecast and Stock picker without rewriting past days", async () => {
      using _clock = new FakeTime(`${THU}T10:00:00.000Z`);
      const room = await hire("Weekend Hire");
      const speaker = await room.unit("SPK-01", { name: "PA Speaker" });
      const lateMic = await room.unit("MIC-01", { name: "Late Mic" });
      await linkItemListing(room.api, speaker.id, room.daily.id, 1);

      const wedPast = await room.book("Past Wed", WED);
      const friBuyer = await room.book("Bob", FRI);
      const satBuyer = await room.book("Alice", SAT);

      // Alice takes Saturday's speaker early on Thursday.
      await room.checkOut(satBuyer, speaker);

      // Friday picker must NOT offer SPK-01 (0 free on Friday).
      const friPicker = await room.app.get(`${friBuyer.path}/stock`);
      expect(friPicker.html).not.toContain(`<option value="${speaker.id}"`);
      // Ordinary reservation for Friday must fail with date_conflict on Friday.
      expect(
        allocationConflict(
          await room.request(friBuyer, speaker, { status: "reserved" }),
        ),
      ).toMatchObject({ code: "date_conflict", conflict_day: FRI });

      // Forecast from Wed..Sat:
      // - Wed (past) stays unaffected: SPK-01 usable_supply = 1.
      // - Fri shows SPK-01 usable_supply = 0 (shortage 1).
      // - Sat counts Alice's loan ONCE: allocated = 1, needed = 1, shortage = 0.
      const fc = await readForecast(room.api, `?from=${WED}&to=${SAT}`);
      const byDay = (date: string) =>
        fc.days.find((d) => d.date === date)?.resources[0];
      expect(byDay(WED)).toMatchObject({ shortage: 0, usable_supply: 1 });
      expect(byDay(FRI)).toMatchObject({ shortage: 1, usable_supply: 0 });
      expect(byDay(SAT)).toMatchObject({
        allocated: 1,
        needed: 1,
        shortage: 0,
        usable_supply: 1,
      });

      // Overdue loan: Tuesday checkout still out on Thursday blocks Thu..Sat in picker & Forecast,
      // without rewriting Wednesday (past day between Tuesday and Thursday).
      const tueBuyer = await room.book("Late Tue", TUE);
      await room.checkOut(tueBuyer, lateMic);
      const friPickerAfterLate = await room.app.get(`${friBuyer.path}/stock`);
      expect(friPickerAfterLate.html).not.toContain(
        `<option value="${lateMic.id}"`,
      );
      expect(
        allocationConflict(
          await room.request(friBuyer, lateMic, { status: "reserved" }),
        ),
      ).toMatchObject({ code: "date_conflict", conflict_day: FRI });
      // Past Wednesday booking can still reserve MIC-01 (current overdue custody does not rewrite past).
      const wedHold = await room.reserve(wedPast, lateMic);
      expect(wedHold.status).toBe("reserved");
    });

    it("handles partial bulk batches, multi-target batch early checkout, and site-midnight timezone boundaries", async () => {
      using _clock = new FakeTime(`${THU}T10:00:00.000Z`);
      const room = await hire("Bulk Hire");
      const cables = await room.bulk("CBL-01", 4, { name: "Cables" });
      const friBuyer = await room.book("Bob", FRI);
      const satBuyer = await room.book("Alice", SAT);
      const sunBuyer = await room.book("Carol", SUN);

      await room.reserve(friBuyer, cables, 1);
      const satHold = await room.reserve(satBuyer, cables, 2);
      const sunHold = await room.reserve(sunBuyer, cables, 2);

      // Individually satHold (2+1=3<=4) or sunHold (2+1=3<=4) would fit on Friday,
      // but checking out BOTH together on Thursday needs 4 + 1 = 5 > 4 on Friday!
      const stockPage = await room.app.get(`/admin/stock/items/${cables.id}`);
      const batchRefused = await room.app.submitPage(
        stockPage,
        ALLOC_TRANSITION_HTML,
        batchTransitionFields("check_out", [satHold, sunHold]),
      );
      expect(batchRefused.status).toBe(302);
      const afterRefusal = await room.app.get(
        batchRefused.location ?? `/admin/stock/items/${cables.id}`,
      );
      expect(afterRefusal.html).toContain(FRI);
      expect(await room.list(`?stock_item_id=${cables.id}`)).toMatchObject([
        {
          id: friBuyer.listingAttendeeId ? expect.any(Number) : 0,
          status: "reserved",
        },
        { status: "reserved" },
        { status: "reserved" },
      ]);

      // Partial batch: checking out satHold alone (qty 2) succeeds, leaving 1 free on Friday and 2 free on Saturday.
      await room.move(satHold, "check_out");
      expect(
        allocationConflict(
          await room.request(friBuyer, cables, {
            quantity: 2,
            status: "reserved",
          }),
        ),
      ).toMatchObject({
        available: 1,
        code: "insufficient_quantity",
        conflict_day: FRI,
        requested: 2,
      });
      const oneMoreSat = await room.reserve(satBuyer, cables, 2);
      expect(oneMoreSat.quantity).toBe(2);
    });

    it("uses site timezone midnight rather than UTC date when deciding whether a handover is early", async () => {
      // 2026-12-17T23:30:00Z is Thursday in UTC, but already Friday 2026-12-18 12:30 in Pacific/Auckland.
      using _clock = new FakeTime("2026-12-17T23:30:00.000Z");
      const room = await hire("Auckland Sound");
      await withSetting({ timezone: "Pacific/Auckland" }, async () => {
        const speaker = await room.unit("NZ-01", { name: "NZ Speaker" });
        const thuBuyer = await room.book("Thu Guest", THU);
        const friBuyer = await room.book("Fri Guest", FRI);
        const satBuyer = await room.book("Sat Guest", SAT);

        // On site Friday (2026-12-18):
        // - Bob holds Thursday (already past in Auckland). Checking out Friday is NOT early -> allowed!
        await room.reserve(thuBuyer, speaker);
        const friAlloc = await room.checkOut(friBuyer, speaker);
        expect(friAlloc.status).toBe("checked_out");
        await room.move(friAlloc, "return");

        // - Now Bob holds Friday (site today). Checking out Saturday IS early -> refused on Friday!
        await room.reserve(friBuyer, speaker);
        expect(
          allocationConflict(
            await room.request(satBuyer, speaker, { status: "checked_out" }),
          ),
        ).toMatchObject({ code: "date_conflict", conflict_day: FRI });
      });
    });
  },
);
