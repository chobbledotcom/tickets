import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Fields } from "#test/blackbox/driver.ts";
import { addedThrough } from "#test/blackbox/seed.ts";
import { boxText, followed } from "#test/blackbox/settings.ts";
import { LIST } from "#test/blackbox/stock/items.ts";
import {
  ALLOC_TRANSITION_HTML,
  deliveryRoom,
  linkItemListing,
  markDone,
  SHEET,
  today,
} from "#test/blackbox/stock-allocations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

describeWithEnv("blackbox > stock forms", { db: true }, () => {
  it("shows one assignment for two legs, guards stale forms and warns about losses", async () => {
    const room = await deliveryRoom("Same Day Hire", "Van Solo");
    const { api, app, daily, driver } = room;
    const date = today();
    const later = addDays(date, 14);
    const unit = await room.unit("UNIT-E1");
    const bulk = await room.bulk("BULK-E1", 5);
    await linkItemListing(api, unit.id, daily.id);
    const job = await room.book("Same Day Job", date);
    const future = await room.book("Future Job", later);
    const undated = await room.book("Undated Job", room.listing);
    await room.assign(job, undefined, "");
    expect((await markDone(driver, await driver.get(SHEET))).status).toBe(302);
    const stock = `${job.path}/stock`;
    const tab = await app.get(stock);
    expectIncludesAll(tab.html, [
      "UNIT-E1",
      "Van Solo",
      t("stock.allocation.leg_done"),
    ]);

    const refused = async (stockItemId: string) => {
      const answer = await app.submitPage(tab, `${stock}/allocate`, {
        status: "reserved",
        stockItemId,
      });
      return (await followed(app, answer)).html;
    };
    expect(await refused("")).toContain(
      t("stock.allocation.error.item_missing"),
    );
    const out = await room.checkOut(job, unit);
    await room.reserve(future, unit);
    expect(await refused(String(unit.id))).toContain(
      t("stock.allocation.error.date_conflict_day", { day: date }),
    );

    await room.assign(job);
    const sheet = await driver.get(SHEET);
    expect(sheet.html).toContain("UNIT-E1");
    expect(sheet.html).not.toContain(
      t("stock.allocation.return_all", { count: 2 }),
    );
    const stale = await driver.submitPage(sheet, `${SHEET}/stock`, {
      revision: String(out.revision + 5),
    });
    expect((await followed(driver, stale)).html).toContain(
      t("stock.allocation.error.stale"),
    );

    await room.checkOut(job, bulk, 3);
    await room.reserve(undated, bulk);
    await room.reserve(future, bulk, 3);
    const bulkPage = await app.get(`${LIST}/${bulk.id}`);
    expect(bulkPage.status).toBe(200);
    expect(bulkPage.html).toContain("Undated Job");
    const servicingId = await addedThrough(app, "/admin/servicing", () =>
      app.submit("/admin/servicing/new", {
        [`quantity${room.listing.id}`]: "1",
        name: "Annual Check",
      }),
    );
    const servicingAlloc = await app.postRaw(
      `/admin/attendees/${servicingId}/stock/allocate`,
      {
        csrfToken: boxText(tab.html, "csrfToken"),
        listingAttendeeId: String(job.listingAttendeeId),
        status: "reserved",
        stockItemId: String(unit.id),
      },
    );
    expect(servicingAlloc.status).toBe(404);

    {
      using _readOnly = withEnv({ READ_ONLY_FROM: "2020-01-01" });
      expect((await app.get(job.path)).html).not.toContain(
        t("stock.allocation.manage_link"),
      );
      expect((await app.get(stock)).status).toBe(302);
      expect((await driver.get(SHEET)).html).not.toContain(`${SHEET}/stock`);
      const readOnlyItem = await app.get(`${LIST}/${unit.id}`);
      expect(readOnlyItem.status).toBe(200);
      expect(readOnlyItem.html).toContain(`href="${job.path}"`);
      expect(readOnlyItem.html).not.toContain(`href="${stock}"`);
      expect(readOnlyItem.html).not.toContain(
        `<th>${t("stock.allocation.actions")}</th>`,
      );
    }

    const page = await app.get(`${LIST}/${unit.id}`);
    const submit = (fields: Fields) =>
      app.submitPage(page, ALLOC_TRANSITION_HTML, fields);
    for (const badReturnTo of [
      "https://evil.test/steal",
      "/admin/..//evil.com",
      "/admin/../../public",
      "/admin/logout",
    ]) {
      const invalid = await submit({
        event: "bogus",
        returnTo: badReturnTo,
      });
      expect(invalid.location).toMatch(new RegExp(`^${LIST}\\?`));
    }
    const pair = `${out.id}:${out.revision}`;
    const errors: [Fields, string][] = [
      [{ allocationId: null, revision: null, target: [pair, pair] }, "stale"],
      [{ allocationId: "99999", revision: "1" }, "not_found"],
    ];
    for (const [fields, key] of errors) {
      const result = await submit({ ...fields, event: "return" });
      expect((await followed(app, result)).html).toContain(
        t(`stock.allocation.error.${key}`),
      );
    }

    for (const [itemPage, sku, count, kind, impact] of [
      [
        page,
        unit.sku,
        1,
        "unit_future_reservations",
        t("stock.allocation.mark_lost_unit_impact"),
      ],
      [
        bulkPage,
        bulk.sku,
        2,
        "bulk_future_shortage",
        t("stock.allocation.mark_lost_bulk_impact", {
          current: 5,
          quantity: 3,
          remaining: 2,
          sku: bulk.sku,
        }),
      ],
    ] as const) {
      const match = itemPage.html.match(
        /href="((\/admin\/stock\/allocations\/\d+\/mark-lost)[^"]*)"/,
      );
      const confirmUrl = requireValue(match?.[1], "mark_lost link").replaceAll(
        "&amp;",
        "&",
      );
      const actionPath = requireValue(match?.[2], "mark_lost action");
      const confirmPage = await app.get(confirmUrl);
      expect(confirmPage.status).toBe(200);
      expect(confirmPage.html).toContain(impact);
      const result = await app.submitPage(confirmPage, actionPath, {});
      expect((await followed(app, result)).html).toContain(
        t(`stock.allocation.warning.${kind}`, { count, sku }),
      );
    }
    const extra = await room.order("No Stock Left", later);
    expect((await app.get(`${extra.path}/stock`)).html).toContain(
      t("stock.allocation.no_candidates"),
    );
  });
});
