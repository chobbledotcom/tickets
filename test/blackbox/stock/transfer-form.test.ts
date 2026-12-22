import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  checkboxValues,
  expectAbsentAll,
  recordPanel,
} from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { followed, READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import { placeHold, releaseHold } from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  attach,
  bookTwoDates,
  LIST,
  link,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import {
  cancelReservation,
  checkLink,
  needRows,
  packingRows,
  pressStock,
  results,
  savedStock,
  stockBooking,
  stockRoot,
  unitBooking,
} from "#test/blackbox/stock/reservations.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestEditorSession } from "#test-utils/session.ts";
import {
  findLinkByText,
  pageRegion,
  pageText,
} from "#test-utils/test-browser/parsing.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

const fieldsFor = (scope: Element, button: string, path: string) => {
  const selected = selectForm(scope, button);
  expect([selected.method, selected.action]).toEqual(["post", path]);
  return Object.fromEntries(selectedEntries(selected));
};

const review = "Review transfer";
const confirm = "Transfer hold";

const confirmation = (
  scope: Element,
  path: string,
  request: Record<string, string>,
) => {
  const save = fieldsFor(scope, confirm, path);
  expect(save).toEqual({
    ...request,
    action: "transfer",
    csrfToken: expect.any(String),
    reviewKey: expect.any(String),
  });
  return save;
};

describeWithEnv("hold transfers on the Stock tab", { db: true }, () => {
  it("reviews one whole hold and all required parts for the selected dates before it saves", async () => {
    using _clock = new FakeTime("2027-01-01T12:00:00Z");
    const room = await stockRoom();
    const { api, app } = room;
    const show = await addDailyRig(api, "Concert");
    const lamp = await addBulkItem(room, {
      name: "Lamps",
      quantity: 3,
      sku: "LAMP",
    });
    const lead = await addBulkItem(room, { quantity: 4 });
    await attach(api, lamp, lead, 2);
    await link(api, show.id, lamp, 1);
    const id = await bookTwoDates(api, show.id);
    const other = await placeHold(api, lamp, "Other band", "2027-01-03", 1);
    const hold = await placeHold(api, lamp, "Sam & Jo", "2027-01-04", 2);
    const date = "2 Jan 27";
    const { base, booking, path } = await checkLink(app, id, date);
    for (const suffix of ["", "&all=1", "&sku=LAM"]) {
      expectAbsentAll((await results(app, path + suffix)).outerHTML, [
        review,
        other.held_for,
        "Sam",
      ]);
    }
    const sku = `${path}&sku=LAMP`;
    const panel = await results(app, sku);
    expect(pageText(panel)).toContain(other.held_for);
    const row = pageRegion(panel, `[data-stock-hold="${hold.id}"]`, "Sam & Jo");
    const source = `Hold #${hold.id} · Held for Sam & Jo · Quantity: 2 · Last day: Monday 4 January 2027`;
    expect(pageText(row)).toContain(source);
    expect(checkboxValues(row, "includeKit")).toEqual({
      all: ["1"],
      checked: [],
    });
    const fields = fieldsFor(row, review, base);
    expect(fields).toEqual({
      action: "reviewHold",
      bookingId: booking,
      csrfToken: expect.any(String),
      holdId: String(hold.id),
      holdRevision: String(hold.revision),
      quantity: "2",
      stockItemId: String(lamp.id),
      view: "sku=LAMP",
    });
    const request = { ...fields, includeKit: "1" };
    const page = await app.postRaw(base, request);
    expect(page.status).toBe(200);
    stockRoot(page);
    const summary = recordPanel(page, review);
    expectIncludesAll(pageText(summary), [
      source,
      `Kai · Booking #${booking} · Concert`,
      "First day: Saturday 2 January 2027 · Last day: Sunday 3 January 2027",
      "Booked: 2",
      "Item: LAMP · Quantity: 2",
      "Required part: CBL-XLR · Quantity: 4",
      "Warning: If you cancel the reservation, the hold will not reopen.",
    ]);
    expect(pageText(summary)).not.toContain(other.held_for);
    expect(findLinkByText(summary, "Cancel")?.href).toBe(sku);
    const save = confirmation(summary, base, request);
    expect(pageText(await results(app, sku))).toContain(source);
    const later = await checkLink(app, id, "4 Jan 27");
    for (const change of [
      { includeKit: null },
      { holdRevision: "99" },
      { bookingId: later.booking },
      { holdId: String(other.id), quantity: "1" },
    ]) {
      expect((await app.postRaw(base, { ...save, ...change })).status).toBe(
        409,
      );
    }
    const saved = await savedStock(
      app,
      await app.postRaw(base, save),
      sku,
      "Hold transferred to booking. Lamps × 2.",
    );
    const selected = pageRegion(
      saved.page,
      `section[data-booking-id="${booking}"]`,
      "Concert",
    );
    expect(needRows(selected).toSorted()).toEqual([
      ["Lamps", "LAMP", "2", "2", "0"],
      ["XLR Cables", "CBL-XLR", "4", "4", "0"],
    ]);
    const units = packingRows(selected).map(({ sku, reserved }) => [
      sku,
      reserved,
    ]);
    expect(units.toSorted()).toEqual([
      [lead.sku, "4"],
      [lamp.sku, "2"],
    ]);
    const remaining = pageText(saved.panel);
    expect(remaining).toContain(other.held_for);
    expect(remaining).not.toContain(hold.held_for);
    expect((await app.postRaw(base, save)).status).toBe(409);
    const cancelled = await pressStock(
      app,
      saved.page,
      lamp.sku,
      "Cancel reservation",
      sku,
    );
    expect(pageText(cancelled.panel)).toContain(other.held_for);
    expect(pageText(cancelled.panel)).not.toContain(hold.held_for);
  });

  it("offers the item alone for all dates when there are too few parts and never reopens the hold", async () => {
    const room = await stockRoom();
    const { api, app, listing } = room;
    const item = await addBulkItem(room, { quantity: 2 });
    const part = await addBulkItem(room, { quantity: 3, sku: "PLUG" });
    await attach(api, item, part, 2);
    const id = await addBooking(api, listing, { name: "Robin" });
    const path = `${LIST}/${item.id}`;
    const action = `${path}/holds`;
    const create = await app.submit(
      path,
      { heldFor: "School", lastDay: "2099-01-01", quantity: "2" },
      action,
    );
    await followed(app, await app.submitPage(create, action));
    const target = await checkLink(app, id);
    const sku = `${target.path}&sku=${item.sku}`;
    const panel = await results(app, sku);
    expect(pageText(panel)).toContain("Not enough parts.");
    expect(panel.querySelector('[name="includeKit"]')).toBeNull();
    const fields = fieldsFor(panel, review, target.base);
    for (const change of [{ quantity: "1" }, { includeKit: "1" }]) {
      const refused = await app.postRaw(target.base, { ...fields, ...change });
      expect(refused.status).toBe(409);
      expect(pageText(stockRoot(refused))).toContain(
        "Check availability again.",
      );
    }
    const page = await app.postRaw(target.base, fields);
    const summary = recordPanel(page, review);
    expect(pageText(summary)).toContain("No date · Booked: 1");
    expect(pageText(summary)).not.toContain("PLUG");
    const save = confirmation(summary, target.base, fields);
    expect((await app.postRaw(target.base, save)).status).toBe(302);
    const reserved = (await stockBooking(app, id)).section;
    expect(packingRows(reserved)).toMatchObject([
      {
        actions: "Check out Cancel reservation",
        extra: "2",
        name: item.name,
        needed: "0",
        reserved: "2",
        sku: item.sku,
      },
    ]);
    const cancel = fieldsFor(reserved, "Cancel reservation", target.base);
    await cancelReservation(app, id, item.sku);
    expect((await app.postRaw(target.base, save)).status).toBe(409);
    expect(pageText(await results(app, sku))).not.toContain("School");
    const replay = await followed(app, await app.submitPage(create, action));
    expect(pageText(replay)).toContain(
      `Someone already transferred hold ${fields.holdId} to reservation #${cancel.reservationId}.`,
    );
  });

  it("keeps both steps private and rejects extra fields, missing keys and released holds", async () => {
    const { app, api, id, unit } = await unitBooking();
    const hold = await placeHold(api, unit, "Private recipient");
    const { path, base } = await checkLink(app, id);
    const sku = `${path}&sku=${unit.sku}`;
    const fields = fieldsFor(await results(app, sku), review, base);
    const page = await app.postRaw(base, fields);
    const save = fieldsFor(recordPanel(page, review), confirm, base);
    const editor = createApp(
      inProcess,
      (await createTestEditorSession()).cookie,
    );
    for (const form of [fields, save]) {
      const denied = await editor.postRaw(base, form);
      expect(denied.status).toBe(403);
      expect(denied.html).not.toContain(hold.held_for);
      for (const extra of [
        { status: "transferred" },
        { holdRevision: null },
        { holdId: ["1", "1"] },
        { includeKit: "0" },
      ]) {
        expect((await app.postRaw(base, { ...form, ...extra })).status).toBe(
          400,
        );
      }
      using _readOnly = withEnv(READ_ONLY_ENV);
      expect((await app.postRaw(base, form)).location).toBe("/read-only");
    }
    {
      using _readOnly = withEnv(READ_ONLY_ENV);
      const readonly = await results(app, sku);
      expect(pageText(readonly)).toContain(hold.held_for);
      expectAbsentAll(readonly.outerHTML, [review, confirm, "holdId"]);
    }
    expect((await app.postRaw(base, { ...save, reviewKey: null })).status).toBe(
      400,
    );
    await releaseHold(api, hold);
    expect((await app.postRaw(base, fields)).status).toBe(409);
    expect((await app.postRaw(base, save)).status).toBe(409);
  });
});
