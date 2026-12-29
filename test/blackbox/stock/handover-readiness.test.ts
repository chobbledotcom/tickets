import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { itemAt } from "#shared/required-value.ts";
import { addDailyRig, SAT, SUN } from "#test/blackbox/bookings/edit-lines.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addBooking, createdId } from "#test/blackbox/seed.ts";
import {
  followed,
  formToken,
  READ_ONLY_ENV,
  toggleFeature,
} from "#test/blackbox/settings.ts";
import {
  checkOut,
  directCheckout,
  handoverForm,
  returnUnit,
} from "#test/blackbox/stock/handover.ts";
import { disableBeforeWrite, placeHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  historyOf,
  itemBody,
  link,
  listedItems,
  moveItem,
  PATH,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { addLocation, listed } from "#test/blackbox/stock/locations.ts";
import {
  packingRows,
  reserve,
  reserveForm,
} from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  createTestAgentSession,
  createTestEditorSession,
  createTestManagerSession,
} from "#test-utils/session.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

type TestApp = Awaited<ReturnType<typeof stockRoom>>["app"];

const reserveQty = async (
  app: TestApp,
  id: number,
  sku: string,
  quantity: number,
  label = "",
) => {
  const { fields, path } = await reserveForm(app, id, sku, label);
  const sent = await app.postRaw(path, {
    ...fields,
    quantity: String(quantity),
  });
  expect(sent.status).toBe(302);
};

const bulkForm = async (app: TestApp, path: string, buttonText: string) => {
  const page = await app.get(path);
  const form = selectForm(page, buttonText);
  return {
    fields: Object.fromEntries(selectedEntries(form)),
    path: form.action,
  };
};

describeWithEnv(
  "Stock handover readiness",
  { db: true, triggers: true },
  () => {
    it("hides Check out all when two reservations conflict with a hold and enforces 409 on blocked POST", async () => {
      using clock = new FakeTime("2026-12-18T23:59:59Z");
      const room = await stockRoom();
      const { api, app } = room;
      const daily = await addDailyRig(api, "Cable hire");
      const cables = await addBulkItem(room, { quantity: 2, sku: "CBL" });
      await link(api, daily.id, cables, 2);
      const id = await createdId(api, "/api/admin/attendees", "attendee", {
        lines: [
          { date: SAT, durationDays: 1, listingId: daily.id, quantity: 1 },
        ],
        name: "Sam",
      });
      await placeHold(api, cables, "Private crew", "2026-12-18", 1);
      await reserveQty(app, id, cables.sku, 1);
      await reserveQty(app, id, cables.sku, 1);

      const path = `/admin/attendees/${id}/stock`;
      const before = await app.get(path);
      const allLabel = t("stock.custody.checkout_all", { count: "2" });
      expectIncludesAll(
        pageText(pageRegion(before, ".handover-summary", "Handover summary")),
        [t("stock.handover.blocked"), "18 Dec 26"],
      );
      expect(
        pageText(pageRegion(before, ".packing-progress", "Packing progress")),
      ).toContain(t("stock.handover.blocked"));
      expect(pageText(before)).not.toContain(allLabel);
      expect(pageText(before)).not.toContain(t("stock.handover.ready"));

      const r1 = await handoverForm(app, id, cables.sku);
      const itemRev = Number(r1.fields.itemRevision);
      const resId = Number(r1.fields.reservationId);
      const rev = Number(r1.fields.revision);
      const targets = [
        { itemRevision: itemRev, reservationId: resId, revision: rev },
        { itemRevision: itemRev, reservationId: resId + 1, revision: rev },
      ];
      const blockedBulk = {
        action: "bulk_handover",
        bookingId: String(r1.fields.bookingId),
        csrfToken: String(r1.fields.csrfToken),
        event: "check_out",
        targets: JSON.stringify(targets),
      };
      expect((await app.postRaw(path, blockedBulk)).status).toBe(409);
      expect(packingRows(await app.get(path))).toMatchObject([
        { out: "0", reserved: "2", sku: "CBL" },
      ]);

      clock.tick(2_000);
      const after = await app.get(path);
      expectIncludesAll(pageText(after), [t("stock.handover.ready"), allLabel]);
      const bulk = await bulkForm(app, path, allLabel);
      const done = await followed(
        app,
        await app.postRaw(bulk.path, bulk.fields),
      );
      expectIncludesAll(pageText(done), [
        t("stock.custody.bulk_out", { count: 2 }),
        t("stock.booking.out"),
      ]);
      expect(packingRows(done)).toMatchObject([
        { out: "2", reserved: "0", sku: "CBL" },
      ]);
      expect((await app.postRaw(bulk.path, bulk.fields)).status).toBe(409);
    });

    it("suppresses self-links while linking an external borrower on the same contested item", async () => {
      using _clock = new FakeTime("2026-12-19T12:00:00Z");
      const room = await stockRoom();
      const { api, app } = room;
      const daily = await addDailyRig(api, "Two hires");
      const cables = await addBulkItem(room, { quantity: 2, sku: "CABLES" });
      await link(api, daily.id, cables, 1);
      const jordan = await createdId(api, "/api/admin/attendees", "attendee", {
        lines: [
          { date: SAT, durationDays: 1, listingId: daily.id, quantity: 1 },
          { date: SUN, durationDays: 1, listingId: daily.id, quantity: 1 },
        ],
        name: "Jordan",
      });
      const carol = await createdId(api, "/api/admin/attendees", "attendee", {
        lines: [
          { date: SAT, durationDays: 1, listingId: daily.id, quantity: 1 },
        ],
        name: "Carol Shaw",
      });
      await followed(app, await directCheckout(app, jordan, cables.sku, 1));
      await reserveQty(app, jordan, cables.sku, 1, "20 Dec 26");
      await followed(app, await directCheckout(app, carol, cables.sku, 1));

      const path = `/admin/attendees/${jordan}/stock`;
      const summary = pageRegion(
        await app.get(path),
        ".handover-summary",
        "Handover summary",
      );
      expectIncludesAll(pageText(summary), [
        t("stock.handover.partial"),
        t("stock.handover.blocker_out", { sku: "CABLES" }),
        "Carol Shaw",
      ]);
      expect(summary.innerHTML).toContain(
        `href="/admin/attendees/${carol}/stock"`,
      );
      expect(summary.innerHTML).not.toContain(`href="${path}"`);
    });

    it("returns multiple batches together, transitions overload false to true, and hides Return all for units", async () => {
      const room = await stockRoom();
      const { api, app, listing } = room;
      const shelf = await addLocation(api, ["bin", "BOX"], {
        max_weight_g: 1000,
      });
      const a = await addBulkItem(room, {
        location_id: shelf.id,
        name: "Lead A",
        quantity: 2,
        sku: "LD-A",
        weight_g: 400,
      });
      const b = await addBulkItem(room, {
        location_id: shelf.id,
        name: "Lead B",
        quantity: 2,
        sku: "LD-B",
        weight_g: 400,
      });
      const unit = await addItem(
        api,
        itemBody(room, { location_id: shelf.id, name: "Mic", sku: "MIC-X" }),
      );
      await link(api, listing.id, a, 1);
      await link(api, listing.id, b, 1);
      const id = await addBooking(api, listing, { name: "Robin" });
      await followed(app, await directCheckout(app, id, a.sku, 1));
      await reserveQty(app, id, b.sku, 1);
      const path = `/admin/attendees/${id}/stock`;
      const singleOut = await app.get(path);
      expectIncludesAll(pageText(singleOut), [
        t("stock.handover.partial"),
        t("stock.handover.remaining", { count: 1, sku: "LD-B" }),
      ]);
      expect(pageText(singleOut)).not.toContain(
        t("stock.custody.return_all", { count: "1" }),
      );
      expect(pageText(singleOut)).not.toContain(
        t("stock.custody.checkout_all", { count: "1" }),
      );

      await followed(app, await checkOut(app, id, b.sku));
      const beforeBox = itemAt(
        (await listed(api)).filter((row) => row.id === shelf.id),
        0,
        "Missing BOX",
      );
      expect(beforeBox.capacity.weight_g).toMatchObject({
        overloaded: false,
        used: 800,
      });

      const returnLabel = t("stock.custody.return_all", { count: "2" });
      const bulk = await bulkForm(app, path, returnLabel);
      const done = await followed(
        app,
        await app.postRaw(bulk.path, bulk.fields),
      );
      expectIncludesAll(pageText(done), [
        t("stock.custody.bulk_back", { count: 2 }),
        "Warning: Over the limit: BOX.",
      ]);
      expect(pageText(done)).not.toContain(t("stock.loss.open_item"));
      expect(packingRows(done)).toMatchObject([
        { out: "0", reserved: "0", sku: "LD-A" },
        { out: "0", reserved: "0", sku: "LD-B" },
      ]);
      const afterBox = itemAt(
        (await listed(api)).filter((row) => row.id === shelf.id),
        0,
        "Missing BOX",
      );
      expect(afterBox.capacity.weight_g).toMatchObject({
        overloaded: true,
        used: 1600,
      });

      // Adding a checked-out serialized unit hides Return all.
      await followed(app, await directCheckout(app, id, a.sku, 1));
      await followed(app, await directCheckout(app, id, unit.sku, 1));
      expect(pageText(await app.get(path))).not.toContain(returnLabel);
    });

    it("checks out serialized units together and rejects damaged, invalid, stale, duplicate, and foreign bulk POSTs", async () => {
      const room = await stockRoom();
      const { api, app, listing } = room;
      const unit = await addItem(api, itemBody(room, { sku: "MIC-1" }));
      const lead = await addItem(
        api,
        itemBody(room, { name: "Mic lead", sku: "LEAD-1" }),
      );
      expect(
        (
          await api.post(`${PATH}/${unit.id}/accessories`, {
            accessory_item_id: lead.id,
            quantity_required: 1,
            required_in_kit: true,
          })
        ).status,
      ).toBe(201);
      await link(api, listing.id, unit, 1);
      const id = await addBooking(api, listing, { name: "Lee" });
      const other = await addBooking(api, listing, { name: "Other" });
      await reserve(app, id, unit.sku);
      await reserve(app, id, lead.sku);
      const path = `/admin/attendees/${id}/stock`;
      const allLabel = t("stock.custody.checkout_all", { count: "2" });
      const readyPage = await app.get(path);
      expectIncludesAll(pageText(readyPage), [
        t("stock.handover.ready"),
        allLabel,
      ]);
      const validBulk = await bulkForm(app, path, allLabel);
      const otherForm = await handoverForm(app, id, unit.sku);
      const otherTargets = JSON.parse(String(validBulk.fields.targets));

      // Invalid payloads fail with 400 and leave stock untouched.
      const base = {
        action: "bulk_handover",
        bookingId: String(otherForm.fields.bookingId),
        csrfToken: String(otherForm.fields.csrfToken),
      };
      for (const bad of [
        {
          event: "check_out",
          targets: JSON.stringify([
            { ...otherTargets[0], destination: [1, "B1"] },
          ]),
        },
        { event: "return", targets: JSON.stringify([otherTargets[0]]) },
        { event: "check_out", targets: "[]" },
      ]) {
        expect((await app.postRaw(path, { ...base, ...bad })).status).toBe(400);
      }

      // Duplicate, stale, and foreign-booking targets fail with 409 atomically.
      expect(
        (
          await app.postRaw(path, {
            ...validBulk.fields,
            targets: JSON.stringify([otherTargets[0], otherTargets[0]]),
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await app.postRaw(path, {
            ...validBulk.fields,
            targets: JSON.stringify([
              otherTargets[0],
              { ...otherTargets[1], revision: 9 },
            ]),
          })
        ).status,
      ).toBe(409);
      expect(
        (await app.postRaw(`/admin/attendees/${other}/stock`, validBulk.fields))
          .status,
      ).toBe(409);

      // Role, read-only, and Warehouse-disabled gates on the valid bulk payload.
      for (const [session, csrfToken] of [
        [await createTestAgentSession(), "agent-csrf"],
        [await createTestEditorSession(), "editor-csrf"],
      ] as const) {
        const denied = createApp(inProcess, session.cookie);
        expect(
          (await denied.postRaw(path, { ...validBulk.fields, csrfToken }))
            .status,
        ).toBe(403);
      }
      {
        using _mode = withEnv(READ_ONLY_ENV);
        expect(pageText(await app.get(path))).not.toContain(allLabel);
        expect((await app.postRaw(path, validBulk.fields)).location).toBe(
          "/read-only",
        );
      }
      {
        using _off = disableBeforeWrite();
        expect((await app.postRaw(path, validBulk.fields)).status).toBe(409);
      }
      await toggleFeature(app, await formToken(app), "warehouse", true);
      expect(packingRows(await app.get(path))).toMatchObject([
        { out: "0", reserved: "1", sku: "LEAD-1" },
        { out: "0", reserved: "1", sku: "MIC-1" },
      ]);

      // Manager succeeds on valid bulk checkout and updates both serialized items + histories.
      const manager = createApp(inProcess, await createTestManagerSession());
      const managerBulk = await bulkForm(manager, path, allLabel);
      const checkedOut = await followed(
        manager,
        await manager.postRaw(managerBulk.path, managerBulk.fields),
      );
      expect(pageText(checkedOut)).toContain(
        t("stock.custody.bulk_out", { count: 2 }),
      );
      for (const item of [unit, lead]) {
        expect((await historyOf(app, item.id))[0]).toEqual([
          "Status changed",
          "Available",
          "Checked out",
        ]);
      }
      const itemsAfter = await listedItems(api);
      expect(itemsAfter.map((item) => item.status)).toEqual([
        "checked_out",
        "checked_out",
      ]);

      // Damaged accessory blocks readiness on a fresh booking.
      await followed(app, await returnUnit(app, id, unit.sku, room.bin.id));
      await followed(app, await returnUnit(app, id, lead.sku, room.bin.id));
      await reserve(app, id, unit.sku);
      await reserve(app, id, lead.sku);
      const freshLead = itemAt(
        (await listedItems(api)).filter((item) => item.id === lead.id),
        0,
        "Missing lead",
      );
      await moveItem(api, lead.id, "report_damaged", freshLead.revision);
      const damagedPage = await app.get(path);
      expectIncludesAll(pageText(damagedPage), [
        t("stock.handover.blocked"),
        t("stock.handover.blocker_unavailable", { sku: "LEAD-1" }),
        t("stock.booking.blocked"),
      ]);
      expect(pageText(damagedPage)).not.toContain(allLabel);
    });

    it("shows overdue warnings only after last day passes and lists external blocker names without IDs", async () => {
      using clock = new FakeTime("2026-12-19T23:59:59Z");
      const room = await stockRoom();
      const { api, app } = room;
      const daily = await addDailyRig(api, "Weekend PA");
      const cables = await addBulkItem(room, {
        name: "Speaker leads",
        quantity: 2,
        sku: "LEAD-A",
      });
      await link(api, daily.id, cables, 1);
      const alice = await createdId(api, "/api/admin/attendees", "attendee", {
        lines: [
          { date: SAT, durationDays: 1, listingId: daily.id, quantity: 1 },
        ],
        name: "Alice Mercer",
      });
      const carol = await createdId(api, "/api/admin/attendees", "attendee", {
        lines: [
          { date: SAT, durationDays: 1, listingId: daily.id, quantity: 1 },
        ],
        name: "Carol Shaw",
      });
      const bob = await createdId(api, "/api/admin/attendees", "attendee", {
        lines: [
          { date: SUN, durationDays: 1, listingId: daily.id, quantity: 1 },
        ],
        name: "Bob Carter",
      });
      await followed(app, await directCheckout(app, alice, cables.sku, 1));
      await followed(app, await directCheckout(app, carol, cables.sku, 1));
      await reserveQty(app, bob, cables.sku, 1);

      expect(
        pageText(await app.get(`/admin/attendees/${alice}/stock`)),
      ).not.toContain(t("stock.handover.overdue"));

      clock.tick(2_000);
      const bobPage = await app.get(`/admin/attendees/${bob}/stock`);
      const summary = pageRegion(
        bobPage,
        ".handover-summary",
        "Handover summary",
      );
      const summaryText = pageText(summary);
      expectIncludesAll(summaryText, [
        t("stock.handover.blocked"),
        t("stock.handover.blocker_out", { sku: "LEAD-A" }),
        "Alice Mercer",
        "Carol Shaw",
      ]);
      expect(summary.innerHTML).toContain(
        `href="/admin/attendees/${alice}/stock"`,
      );
      expect(summary.innerHTML).toContain(
        `href="/admin/attendees/${carol}/stock"`,
      );
      expect(summaryText).not.toContain(`#${alice}`);
      expect(summaryText).not.toContain(`#${carol}`);
      expect(
        pageText(await app.get(`/admin/attendees/${alice}/stock`)),
      ).toContain(t("stock.handover.overdue"));
      await followed(app, await returnUnit(app, alice, cables.sku, "batch"));
      expect(
        pageText(await app.get(`/admin/attendees/${bob}/stock`)),
      ).toContain(t("stock.handover.ready"));
    });
  },
);
