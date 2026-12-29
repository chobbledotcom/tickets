import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addBooking, createdId } from "#test/blackbox/seed.ts";
import {
  followed,
  formToken,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import { checkOut, directCheckout } from "#test/blackbox/stock/handover.ts";
import { disableBeforeWrite, placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  historyOf,
  itemBody,
  link,
  listedItems,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { moveLocation } from "#test/blackbox/stock/locations.ts";
import {
  reserve,
  stockAction,
  stockBooking,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { pageText } from "#test-utils/test-browser/parsing.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

const attendeeApi = "/api/admin/attendees";

const markLostForm = async (
  app: Parameters<typeof stockBooking>[0],
  id: number,
  sku: string,
) => {
  const { base, section } = await stockBooking(app, id);
  const form = stockAction(section, sku, t("stock.loss.action"));
  return { fields: Object.fromEntries(selectedEntries(form)), path: base };
};

const confirmForm = (page: { html: string }) => {
  const form = selectForm(page, t("stock.loss.confirm"));
  return Object.fromEntries(selectedEntries(form));
};

describeWithEnv("Booking stock loss page", { db: true, triggers: true }, () => {
  it("shows Mark lost even when no return bin is open and marks a unit Missing", async () => {
    const { app, api, id, unit, bin } = await unitBooking();
    await reserve(app, id, unit.sku);
    await followed(app, await checkOut(app, id, unit.sku));
    await moveLocation(api, bin.id, "mark_full", bin.revision);
    const { path, fields } = await markLostForm(app, id, unit.sku);
    expect(pageText(await app.get(path))).toContain(t("stock.booking.no_bins"));

    const preview = await app.postRaw(path, fields);
    expect(preview.status).toBe(200);
    expectIncludesAll(pageText(preview), [
      t("stock.loss.heading"),
      t("stock.loss.unit_impact"),
      t("stock.loss.no_upcoming"),
    ]);

    const confirm = confirmForm(preview);
    {
      using _mode = withEnv(READ_ONLY_ENV);
      const readOnlyPage = await app.get(path);
      expect(readOnlyPage.status).toBe(200);
      expect(pageText(readOnlyPage)).not.toContain(t("stock.loss.action"));
      expect((await app.postRaw(path, fields)).location).toBe("/read-only");
      expect((await app.postRaw(path, confirm)).location).toBe("/read-only");
    }

    for (const [session, csrfToken] of [
      [await createTestAgentSession(), "agent-csrf"],
      [await createTestEditorSession(), "editor-csrf"],
    ] as const) {
      const deniedApp = createApp(inProcess, session.cookie);
      expect(
        (await deniedApp.postRaw(path, { ...fields, csrfToken })).status,
      ).toBe(403);
      expect(
        (await deniedApp.postRaw(path, { ...confirm, csrfToken })).status,
      ).toBe(403);
    }

    const beforeHistory = await historyOf(app, unit.id);
    expect((await app.postRaw(path, { ...fields, revision: "9" })).status).toBe(
      409,
    );
    expect(
      (
        await app.postRaw(path, {
          action: "mark_lost",
          csrfToken: fields.csrfToken ?? "",
        })
      ).status,
    ).toBe(400);
    expect((await listedItems(api))[0]?.status).toBe("checked_out");
    expect(await historyOf(app, unit.id)).toEqual(beforeHistory);

    const done = await followed(app, await app.postRaw(path, confirm));
    expect(done.html).toContain('class="success"');
    expect(done.html).not.toContain('class="warning"');
    expect(pageText(done)).toContain(
      t("stock.loss.saved", { name: unit.name }),
    );
    expect((await listedItems(api))[0]?.status).toBe("missing");
    expect(await historyOf(app, unit.id)).toEqual([
      ["Status changed", "Checked out", "Missing"],
      ...beforeHistory,
    ]);

    expect((await app.postRaw(path, confirm)).status).toBe(409);
    expect((await app.postRaw(path, fields)).status).toBe(409);
  });

  it("separates past, upcoming, undated orders and holds, refreshes stale previews, and warns on commit", async () => {
    using clock = new FakeTime("2026-12-14T10:00:00.000Z");
    const room = await stockRoom();
    const { app, api, listing } = room;
    const daily = await addDailyRig(api, "Cable Hire");
    const cables = await addBulkItem(room, { quantity: 6, sku: "CBL-LOSS" });

    await link(api, daily.id, cables, 1);
    const bob = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-14",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Bob Past",
    });
    const bobForm = await stockBooking(app, bob);
    const bobPanel = await app.get(
      `${bobForm.base}?booking=${bobForm.booking}&sku=${cables.sku}`,
    );
    const bobReserve = selectForm(bobPanel, "Reserve");
    expect(
      (
        await app.postRaw(bobForm.base, {
          ...Object.fromEntries(selectedEntries(bobReserve)),
          quantity: "2",
        })
      ).status,
    ).toBe(302);

    clock.tick(2 * 86_400_000);
    const freshApp = createApp(inProcess, await createTestManagerSession());
    const alice = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-16",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Alice Current",
    });
    const eve = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-16",
          durationDays: 6,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Eve Active",
    });
    const carol = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-19",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Carol Future",
    });
    const frank = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-28",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Frank Unaffected",
    });
    const dana = await addBooking(api, listing, { name: "Dana Undated" });

    await followed(
      freshApp,
      await directCheckout(freshApp, alice, cables.sku, 3),
    );
    await followed(
      freshApp,
      await directCheckout(freshApp, eve, cables.sku, 1),
    );
    const carolForm = await stockBooking(freshApp, carol);
    const carolPanel = await freshApp.get(
      `${carolForm.base}?booking=${carolForm.booking}&sku=${cables.sku}`,
    );
    expect(
      (
        await freshApp.postRaw(carolForm.base, {
          ...Object.fromEntries(
            selectedEntries(selectForm(carolPanel, "Reserve")),
          ),
          quantity: "1",
        })
      ).status,
    ).toBe(302);
    const frankForm = await stockBooking(freshApp, frank);
    const frankPanel = await freshApp.get(
      `${frankForm.base}?booking=${frankForm.booking}&sku=${cables.sku}`,
    );
    expect(
      (
        await freshApp.postRaw(frankForm.base, {
          ...Object.fromEntries(
            selectedEntries(selectForm(frankPanel, "Reserve")),
          ),
          quantity: "1",
        })
      ).status,
    ).toBe(302);
    const danaForm = await stockBooking(freshApp, dana);
    const danaPanel = await freshApp.get(
      `${danaForm.base}?booking=${danaForm.booking}&sku=${cables.sku}`,
    );
    expect(
      (
        await freshApp.postRaw(danaForm.base, {
          ...Object.fromEntries(
            selectedEntries(selectForm(danaPanel, "Reserve")),
          ),
          quantity: "1",
        })
      ).status,
    ).toBe(302);

    const { path, fields } = await markLostForm(freshApp, alice, cables.sku);
    const preview = await freshApp.postRaw(path, fields);
    expect(preview.status).toBe(200);
    const staleConfirm = confirmForm(preview);

    const secret = "Secret choir";
    await placeHold(
      api,
      savedItem(await api.get(`${PATH}/${cables.id}`)),
      secret,
      "2026-12-20",
      1,
    );

    const refreshed = await freshApp.postRaw(path, staleConfirm);
    expect(refreshed.status).toBe(409);
    const text = pageText(refreshed);
    expect(text).toContain(secret);
    expect(refreshed.html).toContain(`/admin/stock/items/${cables.id}#holds`);
    expect(text).not.toContain("Hold #");
    expect(text).not.toContain("Booking #");
    expect(text).not.toContain("Frank Unaffected");
    expectIncludesAll(text, [
      t("stock.loss.changed"),
      "Cable Hire",
      "19-20 Dec 26",
      t("stock.loss.upcoming_heading"),
      t("stock.loss.affected_holds"),
      t("stock.loss.affected_orders"),
      t("stock.loss.undated_orders"),
      t("stock.loss.past_heading"),
      t("stock.item_status.checked_out"),
      "Eve Active",
      "Carol Future",
      "Dana Undated",
      "Bob Past",
    ]);
    const upcomingIdx = text.indexOf(t("stock.loss.upcoming_heading"));
    const undatedIdx = text.indexOf(t("stock.loss.undated_orders"));
    const pastIdx = text.indexOf(t("stock.loss.past_heading"));
    expect(text.indexOf("Carol Future")).toBeGreaterThan(upcomingIdx);
    expect(text.indexOf("Carol Future")).toBeLessThan(pastIdx);
    expect(text.indexOf("Dana Undated")).toBeGreaterThan(undatedIdx);
    expect(text.indexOf("Dana Undated")).toBeLessThan(pastIdx);
    expect(text.indexOf("Bob Past")).toBeGreaterThan(pastIdx);

    const freshConfirm = confirmForm(refreshed);
    const committed = await followed(
      freshApp,
      await freshApp.postRaw(path, freshConfirm),
    );
    expect(committed.html).toContain('class="warning"');
    expect(committed.html).not.toContain('class="success"');
    expect(committed.html).toContain(`/admin/stock/items/${cables.id}`);
    expectIncludesAll(pageText(committed), [
      t("stock.loss.saved", { name: cables.name }),
      t("stock.loss.warning.bulk", { count: 1, sku: cables.sku }),
      t("stock.loss.open_item"),
    ]);
    expect((await listedItems(api))[0]?.quantity).toBe(3);
  });

  it("refuses mark lost when Warehouse is disabled before the write and shows unit future warning", async () => {
    using _clock = new FakeTime("2026-12-16T10:00:00.000Z");
    const room = await stockRoom();
    const { app, api } = room;
    const daily = await addDailyRig(api, "Mic Hire");
    const unit = await addItem(api, itemBody(room, { sku: "MIC-LOSS" }));
    await link(api, daily.id, unit, 1);
    const first = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-16",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "First Customer",
    });
    const second = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-19",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Second Customer",
    });
    await reserve(app, second, unit.sku);
    await followed(app, await directCheckout(app, first, unit.sku, 1));
    const { path, fields } = await markLostForm(app, first, unit.sku);
    const preview = await app.postRaw(path, fields);
    expect(pageText(preview)).toContain("Second Customer");
    const confirm = confirmForm(preview);

    {
      using _switch = disableBeforeWrite();
      const refused = await app.postRaw(path, confirm);
      expect(refused.status).toBe(409);
      expect(pageText(refused)).toContain(
        t("stock.hold.error.warehouse_disabled"),
      );
    }

    await toggleFeature(app, await formToken(app), "warehouse", true);
    const done = await followed(app, await app.postRaw(path, confirm));
    expect(done.html).toContain('class="warning"');
    expect(done.html).toContain(`/admin/stock/items/${unit.id}`);
    expectIncludesAll(pageText(done), [
      t("stock.loss.saved", { name: unit.name }),
      t("stock.loss.warning.unit", { count: 1, sku: unit.sku }),
      t("stock.loss.open_item"),
    ]);
  });
});
