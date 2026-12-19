import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Fields } from "#test/blackbox/driver.ts";
import { addedThrough } from "#test/blackbox/seed.ts";
import { boxText, followed, READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import {
  ALLOC_TRANSITION_HTML,
  batchTransitionFields,
  deliveryRoom,
  hire,
  linkItemListing,
  markDone,
  SHEET,
  today,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { LIST } from "#test/blackbox/stock/items.ts";
import { inTurn } from "#test/blackbox/stock/locations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

describeWithEnv("blackbox > stock forms", { db: true }, () => {
  it("keeps the current dates and the proposed quantity on a stale service edit", async () => {
    const { app, daily } = await hire("Maintenance");
    const field = `quantity${daily.id}`;
    const original = {
      [field]: "1",
      dayCount: "1",
      name: "Inspect",
      startDate: today(),
    };
    const id = await addedThrough(app, "/admin/servicing", () =>
      app.submit("/admin/servicing/new", original),
    );
    const path = `/admin/servicing/${id}`;
    const first = await app.get(path);
    const later = addDays(today(), 3);
    const changed = await app.submitPage(first, path, {
      ...original,
      startDate: later,
    });
    expect(changed.status).toBe(302);
    const stale = await app.submitPage(first, path, {
      ...original,
      [field]: "2",
      name: "Deep clean",
    });
    expect(stale.status).toBe(409);
    expect(stale.html).toContain(t("servicing.review_dates"));
    expect(boxText(stale.html, "startDate")).toBe(later);
    expect(boxText(stale.html, field)).toBe("2");
    expect(boxText(stale.html, "name")).toBe("Deep clean");
    const saved = await app.get(path);
    expect(boxText(saved.html, field)).toBe("1");
    expect(boxText(saved.html, "name")).toBe("Inspect");
    const reviewed = await app.submitPage(stale, path, {
      servicingRevision: boxText(stale.html, "servicingRevision"),
    });
    expect(reviewed.status).toBe(302);
    const confirmed = await app.get(path);
    expect(boxText(confirmed.html, "startDate")).toBe(later);
    expect(boxText(confirmed.html, field)).toBe("2");
    expect(boxText(confirmed.html, "name")).toBe("Deep clean");
  });

  it("finds a full SKU beyond the first page and checks the booking dates", async () => {
    const room = await hire("Browse");
    await inTurn(
      Array.from({ length: 20 }, (_, i) => `UNIT-${i}`),
      (sku) => room.unit(sku),
    );
    const extra = await room.bulk("LATE", 6);
    const required = await room.unit("MATCH");
    await linkItemListing(room.api, required.id, room.daily.id);
    const day = today();
    await room.reserve(await room.book("Earlier", day), extra, 4);
    const order = await room.order("Later", day);
    const path = `${order.path}/stock`;
    const first = await room.app.get(path);
    expectIncludesAll(first.html, ["MATCH", "UNIT-0", "Next items"]);
    expect(first.html).not.toContain("LATE —");
    const href = requireValue(
      first.html.match(/href="([^"]+\?after=\d+)"/)?.[1],
      "next items",
    );
    const second = await room.app.get(href);
    expectIncludesAll(second.html, ["LATE", "2 free"]);
    expect(second.html).not.toContain("UNIT-0");
    const exact = await room.app.get(`${path}?sku=late`);
    expectIncludesAll(exact.html, ["LATE", "2 free"]);
    expect(exact.html).not.toContain("UNIT-0");
    expect((await room.app.get(`${path}?sku=lat`)).html).toContain(
      t("stock.allocation.not_found"),
    );
  });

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

    const refused = async (stockItemId: string, expectedStatus: number) => {
      const answer = await app.submitPage(tab, `${stock}/allocate`, {
        status: "reserved",
        stockItemId,
      });
      expect(answer.status).toBe(expectedStatus);
      return answer.html;
    };
    expect(await refused("", 400)).toContain(
      t("stock.allocation.error.item_missing"),
    );
    const out = await room.checkOut(job, unit);
    await room.reserve(future, unit);
    expect(await refused(String(unit.id), 409)).toContain(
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
      using _readOnly = withEnv(READ_ONLY_ENV);
      expect((await app.get(job.path)).html).not.toContain(
        t("stock.allocation.manage_link"),
      );
      expect((await app.get(stock)).status).toBe(200);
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
    const destination = JSON.stringify([out.id, room.bin.id, room.bin.path]);
    const errors: [Fields, string][] = [
      [
        batchTransitionFields("return", [out, out], {
          targetLocation: [destination, destination],
        }),
        "stale",
      ],
      [
        {
          allocationId: "99999",
          event: "return",
          expectedLocationId: String(room.bin.id),
          expectedLocationPath: room.bin.path,
          revision: "1",
        },
        "not_found",
      ],
    ];
    for (const [fields, key] of errors) {
      const result = await submit(fields);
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
