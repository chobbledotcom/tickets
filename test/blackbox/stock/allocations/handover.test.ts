import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { itemAt } from "#shared/required-value.ts";
import { attendeeIds, linesOnDates } from "#test/blackbox/bookings/discos.ts";
import {
  addPool,
  bookingLines,
  deliveryRoom,
  FORECAST_PAGE,
  hire,
  linkItemListing,
  linkPoolListing,
  pressStock,
  SHEET,
  today,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const checkoutEvent = 'name="event" type="hidden" value="check_out"';

describeWithEnv("blackbox > order handover", { db: true }, () => {
  it("separates supply, extra stock, kit gaps and a partial handover on both pages", async () => {
    const room = await deliveryRoom("Rehearsal", "Van A");
    const { api, app, daily, driver } = room;
    const pool = await addPool(api, "Speakers");
    const speaker = await room.unit("PA-A", { pool_id: pool.id });
    const second = await room.unit("PA-B", { pool_id: pool.id });
    const extra = await room.unit("OTHER");
    const leads = await room.bulk("LEADS", 3, { name: "Power leads" });
    await room.requireAccessory(second, leads, 3);
    await linkPoolListing(api, pool.id, daily.id, 2);
    const date = today();
    const job = await room.book("Alice", date);
    await room.assign(job);
    const stock = () => app.get(`${job.path}/stock`);
    const sheet = () => driver.get(SHEET);
    const ready = t("stock.handover.ready");
    const forecast = await app.get(`${FORECAST_PAGE}?from=${date}&to=${date}`);
    expectIncludesAll(forecast.html, [
      t("stock.forecast.enough"),
      t("stock.handover.unassigned"),
      t("stock.plan.status.review_suggestion"),
    ]);
    expect(forecast.html).not.toContain(ready);
    expect((await sheet()).html).toContain("Speakers — 0 of 2 assigned");
    const first = await room.reserve(job, speaker);
    await room.reserve(job, extra);
    for (const load of [stock, sheet]) {
      const { html } = await load();
      expectIncludesAll(html, [
        "Speakers — 1 of 2 assigned",
        t("stock.handover.extra", { count: 1, sku: "OTHER" }),
        t("stock.handover.unassigned"),
      ]);
      expect(html).not.toContain(ready);
    }
    await room.reserve(job, second);
    const missing = await stock();
    expect(missing.html).toContain("LEADS — Power leads — 0 of 3 assigned");
    expect(missing.html).not.toContain(ready);
    await room.reserve(job, leads, 3);
    expect((await stock()).html).toContain(ready);
    expect((await sheet()).html).toContain(ready);
    await room.move(first, "check_out");
    const partlyOut = await sheet();
    for (const { html } of [partlyOut, await stock()]) {
      expectIncludesAll(html, [
        t("stock.handover.partial"),
        t("stock.handover.remaining", { count: 3, sku: "LEADS" }),
      ]);
      expect(html).not.toContain(ready);
    }
    const all = t("stock.allocation.checkout_all", { count: 3 });
    expect((await pressStock(driver, partlyOut, all)).status).toBe(302);
    const out = await sheet();
    expect(out.html).not.toContain(checkoutEvent);
    expect(out.html).not.toContain(t("stock.handover.partial"));
    expect(out.html).toContain(t("stock.allocation.return_all", { count: 4 }));
    expect((await room.list()).map((row) => row.status)).toEqual([
      "checked_out",
      "checked_out",
      "checked_out",
      "checked_out",
    ]);
  });

  it("keeps the next reservation when the previous customer is late", async () => {
    using clock = new FakeTime("2026-12-19T23:59:59Z");
    const room = await deliveryRoom("Weekend hire", "Van B");
    const speaker = await room.unit("PA-A", { name: "Speaker A" });
    await linkItemListing(room.api, speaker.id, room.daily.id);
    const alice = await room.book("Alice", today());
    const bob = await room.book("Bob", addDays(today(), 1));
    await room.assign(bob);
    const loan = await room.checkOut(alice, speaker);
    const next = await room.reserve(bob, speaker);
    clock.tick(2_000);
    const path = `${bob.path}/stock`;
    const blocked = await room.app.get(`${path}?sku=OTHER`);
    const driver = await room.driver.get(SHEET);
    for (const { html } of [blocked, driver]) {
      expectIncludesAll(html, [
        "PA-A — Speaker A — 1 of 1 assigned",
        t("stock.handover.blocked"),
        today(),
      ]);
      expect(html).not.toContain(t("stock.handover.ready"));
      expect(html).not.toContain(checkoutEvent);
    }
    expect(blocked.html).toContain(`href="${alice.path}/stock"`);
    expect(driver.html).not.toContain(alice.path);
    expect(driver.html).not.toContain("Alice");
    expect((await room.app.get(`${alice.path}/stock`)).html).toContain(
      t("stock.handover.overdue"),
    );
    await room.move(loan, "return");
    expect(await room.list(`?attendee_id=${bob.attendeeId}`)).toEqual([next]);
    expect((await room.app.get(path)).html).toContain(
      t("stock.handover.ready"),
    );
    await room.itemEvent(speaker, "start_maintenance");
    const damaged = await room.driver.get(SHEET);
    expect(damaged.html).toContain(t("stock.item_status.maintenance"));
    expect(damaged.html).not.toContain(checkoutEvent);
    expect(damaged.html).not.toContain(t("stock.handover.ready"));
  });

  it("does not offer a whole batch when only one reservation fits before a hold ends", async () => {
    using clock = new FakeTime("2026-12-18T23:59:59Z");
    const room = await hire("Cable hire");
    const cable = await room.bulk("CBL", 2);
    await linkItemListing(room.api, cable.id, room.daily.id, 2);
    const job = await room.book("Sam", addDays(today(), 1));
    await placeHold(room.api, cable, "Private recipient", today(), 1);
    await room.reserve(job, cable);
    await room.reserve(job, cable);
    const path = `${job.path}/stock`;
    const before = await room.app.get(path);
    const all = t("stock.allocation.checkout_all", { count: 2 });
    expectIncludesAll(before.html, [
      t("stock.handover.blocked"),
      today(),
      checkoutEvent,
    ]);
    expect(before.html).not.toContain(all);
    expect(before.html).not.toContain(t("stock.handover.ready"));
    clock.tick(2_000);
    expectIncludesAll((await room.app.get(path)).html, [
      t("stock.handover.ready"),
      all,
    ]);
  });

  it("checks the whole order when two lines need the same stock early", async () => {
    using clock = new FakeTime("2026-12-18T23:59:59Z");
    const room = await hire("Two dates");
    const { api, app, daily } = room;
    const cables = await room.bulk("CABLES", 2);
    await linkItemListing(api, cables.id, daily.id);
    await placeHold(api, cables, "Other hire", today(), 1);
    const dates = [addDays(today(), 1), addDays(today(), 2)];
    const order = await api.post("/api/admin/attendees", {
      email: "two@example.test",
      lines: linesOnDates(daily, dates),
      name: "Two hires",
    });
    expect(order.status).toBe(201);
    const id = itemAt(await attendeeIds(api, daily), 0, "Expected a customer");
    const path = `/admin/attendees/${id}/stock`;
    const lines = bookingLines(await app.get(path));
    await room.reserve(itemAt(lines, 0, "Saturday"), cables);
    const partial = await app.get(path);
    expect(partial.html).toContain(t("stock.handover.unassigned"));
    expect(partial.html).not.toContain(t("stock.handover.ready"));
    await room.reserve(itemAt(lines, 1, "Sunday"), cables);
    const assigned = await app.get(path);
    expect(assigned.html).toContain(
      t("stock.handover.claimed", {
        day: today(),
        sku: "CABLES",
      }),
    );
    expect(assigned.html).not.toContain(t("stock.handover.ready"));
    expect(assigned.html).not.toContain(t("stock.handover.unassigned"));
    clock.tick(2_000);
    expect((await app.get(path)).html).toContain(t("stock.handover.ready"));
  });
});
