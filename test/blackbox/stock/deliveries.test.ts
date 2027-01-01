/** Black-box tests for delivery run sheet stock handover, leg scoping, and privacy. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { addDays } from "#shared/dates/index.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { createdId } from "#test/blackbox/seed.ts";
import {
  followed,
  formToken,
  READ_ONLY_ENV,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { assignOwnerAgents } from "#test-utils/deliveries.ts";
import { withEnv } from "#test-utils/env.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";
import {
  expectUnchangedReservation,
  pressForm,
  setupDeliveryRoom,
} from "./deliveries.ts";
import { checkOut, handoverForm } from "./handover.ts";
import { addBulkItem, type stockRoom } from "./items.ts";
import { addLocation } from "./locations.ts";
import { reserve, reserveForm } from "./reservations.ts";

const SHEET = "/admin/deliveries";
const STOCK_POST = "/admin/deliveries/stock";
const TODAY = parseDateStringOrThrow("2026-12-18", "test date");
const FUTURE = addDays(TODAY, 5);
const YESTERDAY = addDays(TODAY, -1);

type Room = Awaited<ReturnType<typeof stockRoom>>;

const setupRoom = async () => {
  const room = await setupDeliveryRoom("Rig Hire", ["Van A", "Van B"]);
  const driverA = requireValue(room.drivers[0], "driverA");
  const driverB = requireValue(room.drivers[1], "driverB");
  const vanA = requireValue(room.vans[0], "vanA");
  const vanB = requireValue(room.vans[1], "vanB");
  return { ...room, driverA, driverB, vanA, vanB };
};

const readHandoverFields = async (
  app: Room["app"],
  attendeeId: number,
  sku: string,
  label = "",
) => {
  const { fields } = await handoverForm(app, attendeeId, sku, undefined, label);
  return fields;
};

describeWithEnv("delivery run sheet stock handover", { db: true }, () => {
  it("isolates drivers, enforces leg-date event scoping, and supports combined unit/bulk handover", async () => {
    using _clock = new FakeTime("2026-12-18T09:00:00Z");
    const room = await setupRoom();
    const { app, assign, book, driverA, driverB, vanA, vanB } = room;

    const unitA = await room.addUnit("UNIT-A");
    const unitB = await room.addUnit("UNIT-B");
    const bulkA = await addBulkItem(room, { quantity: 5, sku: "BULK-A" });
    const altBin = await addLocation(room.api, ["bin", "B2"], {
      name: "Bin B2",
    });

    // Combined 1-day hire on Van A (check_out + return both permitted today).
    const orderA = await book("Alice A", TODAY, 1);
    await assign(orderA, vanA, vanA);
    await reserve(app, orderA, unitA.sku);
    const bulkFormA = await reserveForm(app, orderA, bulkA.sku);
    expect(
      (
        await app.postRaw(bulkFormA.path, {
          ...bulkFormA.fields,
          quantity: "2",
        })
      ).status,
    ).toBe(302);

    // Separate booking on Van B (hidden from Driver A, forged POST refused).
    const orderB = await book("Bob B", TODAY, 1);
    await assign(orderB, vanB, vanB);
    await reserve(app, orderB, unitB.sku);
    const bFields = await readHandoverFields(app, orderB, unitB.sku);

    const sheetA = await driverA.get(SHEET);
    expect(sheetA.status).toBe(200);
    expectIncludesAll(sheetA.html, [
      "Alice A",
      "UNIT-A",
      "BULK-A ×2",
      t("stock.custody.checkout_all", { count: "2" }),
    ]);
    expectExcludesAll(sheetA.html, [
      "Bob B",
      "UNIT-B",
      "/admin/attendees/",
      "/admin/stock/",
      "Mark lost",
      "Cancel reservation",
    ]);

    const sheetB = await driverB.get(SHEET);
    expectIncludesAll(sheetB.html, ["Bob B", "UNIT-B"]);
    expect(sheetB.html).not.toContain("Alice A");

    // Driver A forging Driver B's reservation gets not_yours with zero writes.
    const csrfA = await formToken(driverA, SHEET);
    const forgedDriver = await driverA.postRaw(STOCK_POST, {
      action: "check_out",
      csrfToken: csrfA,
      date: TODAY,
      itemRevision: requireValue(bFields.itemRevision, "itemRevision"),
      reservationId: requireValue(bFields.reservationId, "reservationId"),
      revision: requireValue(bFields.revision, "revision"),
    });
    expect(redirectOf(forgedDriver)).toContain(SHEET);
    expect((await followed(driverA, forgedDriver)).html).toContain(
      t("deliveries.not_yours"),
    );
    await expectUnchangedReservation(app, orderB, unitB.sku, bFields);

    // Duplicate field name rejected cleanly before parsing.
    const dupField = await driverA.postRaw(STOCK_POST, {
      action: "check_out",
      csrfToken: csrfA,
      date: [TODAY, TODAY],
      itemRevision: requireValue(bFields.itemRevision, "itemRevision"),
      reservationId: requireValue(bFields.reservationId, "reservationId"),
      revision: requireValue(bFields.revision, "revision"),
    });
    expect((await followed(driverA, dupField)).html).toContain(
      t("deliveries.invalid_request"),
    );
    await expectUnchangedReservation(app, orderB, unitB.sku, bFields);

    // Forged actions (mark_lost, cancel) and invalid payload rejected cleanly.
    const badAction = await driverA.postRaw(STOCK_POST, {
      action: "mark_lost",
      csrfToken: csrfA,
      date: TODAY,
      reservationId: requireValue(bFields.reservationId, "reservationId"),
      revision: requireValue(bFields.revision, "revision"),
    });
    expect((await followed(driverA, badAction)).html).toContain(
      t("deliveries.invalid_request"),
    );
    await expectUnchangedReservation(app, orderB, unitB.sku, bFields);

    // Bulk check out all on Alice's combined leg.
    const outAll = await pressForm(
      driverA,
      SHEET,
      t("stock.custody.checkout_all", { count: "2" }),
    );
    expect(redirectOf(outAll)).toMatch(/^\/admin\/deliveries\?flash=/);
    expect((await followed(driverA, outAll)).html).toContain(
      t("stock.custody.bulk_out", { count: 2 }),
    );

    // Return serialized unit to chosen active bin + return bulk batch directly.
    const afterOut = await driverA.get(SHEET);
    expect(afterOut.html).toContain("Return bin");
    const unitReturnForm = selectForm(afterOut, t("stock.booking.return"));
    const unitReturned = await driverA.postRaw(unitReturnForm.action, {
      ...Object.fromEntries(selectedEntries(unitReturnForm)),
      destination: JSON.stringify([altBin.id, altBin.path]),
    });
    expect((await followed(driverA, unitReturned)).html).toContain(
      t("stock.custody.back", { bin: altBin.path, name: unitA.name }),
    );

    const bulkReturn = await pressForm(
      driverA,
      SHEET,
      t("stock.booking.return_batch", { bin: room.bin.path, count: "2" }),
    );
    expect((await followed(driverA, bulkReturn)).html).toContain(
      t("stock.custody.back", { bin: room.bin.path, name: bulkA.name }),
    );
    const aliceStock = await app.get(`/admin/attendees/${orderA}/stock`);
    expect(aliceStock.status).toBe(200);
    expect(aliceStock.html).toContain("Alice A");
    expectExcludesAll(aliceStock.html, [
      t("stock.booking.return"),
      "UNIT-A",
      "BULK-A",
    ]);
    expect((await app.get(`/admin/stock/items/${unitA.id}`)).html).toContain(
      altBin.path,
    );
    expect((await app.get(`/admin/stock/items/${bulkA.id}`)).html).toContain(
      room.bin.path,
    );
  });

  it("scopes two-date and split same-day legs, hides blocker identities, and keeps staff ?date=", async () => {
    using _clock = new FakeTime("2026-12-18T09:00:00Z");
    const room = await setupRoom();
    const { api, app, assign, book, daily, driverA, vanA } = room;

    // 2-day hire: drop-off today (check_out only), collection tomorrow (return only).
    const twoDayUnit = await room.addUnit("TWO-1");
    const twoDay = await book("Two Day", TODAY, 2);
    await assign(twoDay, vanA, vanA);
    await reserve(app, twoDay, twoDayUnit.sku);
    const twoFields = await readHandoverFields(app, twoDay, twoDayUnit.sku);

    const csrfA = await formToken(driverA, SHEET);
    // Forging return on today's drop-off leg is refused with zero writes.
    const wrongLeg = await driverA.postRaw(STOCK_POST, {
      action: "return",
      csrfToken: csrfA,
      date: TODAY,
      destination: JSON.stringify([room.bin.id, room.bin.path]),
      itemRevision: requireValue(twoFields.itemRevision, "itemRevision"),
      reservationId: requireValue(twoFields.reservationId, "reservationId"),
      revision: requireValue(twoFields.revision, "revision"),
    });
    expect((await followed(driverA, wrongLeg)).html).toContain(
      t("deliveries.not_yours"),
    );
    await expectUnchangedReservation(app, twoDay, twoDayUnit.sku, twoFields);

    // Forging a date outside today/tomorrow as an agent is rejected.
    const badDate = await driverA.postRaw(STOCK_POST, {
      action: "check_out",
      csrfToken: csrfA,
      date: FUTURE,
      itemRevision: requireValue(twoFields.itemRevision, "itemRevision"),
      reservationId: requireValue(twoFields.reservationId, "reservationId"),
      revision: requireValue(twoFields.revision, "revision"),
    });
    expect((await followed(driverA, badDate)).html).toContain(
      t("deliveries.invalid_request"),
    );
    await expectUnchangedReservation(app, twoDay, twoDayUnit.sku, twoFields);

    // Agent submitting selectedDate stays pinned to /admin/deliveries (no ?date=).
    const agentOut = await pressForm(
      driverA,
      SHEET,
      t("stock.item.event.check_out"),
      { selectedDate: FUTURE },
    );
    expect(redirectOf(agentOut)).not.toContain("date=");
    expect((await followed(driverA, agentOut)).html).toContain(
      t("stock.custody.out", { name: twoDayUnit.name }),
    );

    // Competing booking blocks early checkout and hides external customer name & link.
    const shared = await room.addUnit("SHR-1");
    const secret = await book("Secret External Person", TODAY, 1);
    const blocked = await book("Blocked Driver Job", addDays(TODAY, 1), 1);
    await assign(blocked, vanA, vanA);
    await reserve(app, blocked, shared.sku);
    const blockedFields = await readHandoverFields(app, blocked, shared.sku);
    await reserve(app, secret, shared.sku);

    const blockedSheet = await driverA.get(SHEET);
    expect(blockedSheet.status).toBe(200);
    expectIncludesAll(blockedSheet.html, [
      "Blocked Driver Job",
      t("stock.handover.blocked"),
      t("stock.handover.blocker_claimed", { sku: shared.sku }),
      "18 Dec 26",
      t("stock.booking.blocked"),
    ]);
    expectExcludesAll(blockedSheet.html, [
      "Secret External Person",
      "/admin/attendees/",
      "/admin/stock/",
    ]);
    expect((await app.get(`/admin/attendees/${blocked}/stock`)).html).toContain(
      "Secret External Person",
    );
    // Direct POST for an owned but blocked checkout returns conflict with zero writes.
    const blockedPost = await driverA.postRaw(STOCK_POST, {
      action: "check_out",
      csrfToken: csrfA,
      date: addDays(TODAY, 1),
      itemRevision: requireValue(blockedFields.itemRevision, "itemRevision"),
      reservationId: requireValue(blockedFields.reservationId, "reservationId"),
      revision: requireValue(blockedFields.revision, "revision"),
    });
    expect((await followed(driverA, blockedPost)).html).toContain(
      t("stock.custody.conflict"),
    );
    const blockedAfter = await app.get(`/admin/attendees/${blocked}/stock`);
    expectIncludesAll(blockedAfter.html, [
      shared.sku,
      t("stock.booking.blocked"),
    ]);
    expectExcludesAll(blockedAfter.html, [
      t("stock.item.event.check_out"),
      t("stock.booking.return"),
    ]);

    // Staff viewing /admin/deliveries?date=<future> keeps ?date= on mark + stock redirects.
    await assignOwnerAgents([vanA]);
    const futureOrder = await book("Future Job", FUTURE, 1);
    await assign(futureOrder, vanA, vanA);
    const futureUnit = await room.addUnit("FUT-1");
    await reserve(app, futureOrder, futureUnit.sku);
    const futureFields = await readHandoverFields(
      app,
      futureOrder,
      futureUnit.sku,
    );
    const futurePath = `${SHEET}?date=${FUTURE}`;
    const marked = await pressForm(app, futurePath, t("deliveries.mark_done"));
    expect(redirectOf(marked)).toContain(`${futurePath}&`);
    expect((await followed(app, marked)).html).toContain(
      t("deliveries.marked_done"),
    );

    const staffOut = await pressForm(
      app,
      futurePath,
      t("stock.item.event.check_out"),
    );
    expect(redirectOf(staffOut)).toContain(`${futurePath}&`);
    expect((await followed(app, staffOut)).html).toContain(
      t("stock.custody.out", { name: futureUnit.name }),
    );
    const afterOutFields = (
      await handoverForm(app, futureOrder, futureUnit.sku, room.bin.id)
    ).fields;

    // Stale revision keeps ?date= and reports conflict.
    const stale = await app.postRaw(STOCK_POST, {
      action: "return",
      csrfToken: await formToken(app, futurePath),
      date: FUTURE,
      destination: JSON.stringify([room.bin.id, room.bin.path]),
      itemRevision: requireValue(futureFields.itemRevision, "itemRevision"),
      reservationId: requireValue(futureFields.reservationId, "reservationId"),
      revision: "99",
      selectedDate: FUTURE,
    });
    expect(redirectOf(stale)).toContain(`${futurePath}&`);
    expect((await followed(app, stale)).html).toContain(
      t("stock.custody.conflict"),
    );
    const afterStaleFields = (
      await handoverForm(app, futureOrder, futureUnit.sku, room.bin.id)
    ).fields;
    expect(afterStaleFields.itemRevision).toBe(afterOutFields.itemRevision);
    expect(afterStaleFields.revision).toBe(afterOutFields.revision);

    // Invalid staff stock POST keeps ?date= on redirect.
    const badStaffStock = await app.postRaw(STOCK_POST, {
      action: "mark_lost",
      csrfToken: await formToken(app, futurePath),
      date: FUTURE,
      selectedDate: FUTURE,
    });
    expect(redirectOf(badStaffStock)).toContain(`${futurePath}&`);
    expect((await followed(app, badStaffStock)).html).toContain(
      t("deliveries.invalid_request"),
    );

    // Same customer, same listing, two lines on the same day (one collecting, one dropping off).
    const splitId = await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [
        { date: YESTERDAY, durationDays: 2, listingId: daily.id, quantity: 1 },
        { date: TODAY, durationDays: 2, listingId: daily.id, quantity: 1 },
      ],
      name: "Split Customer",
    });
    await assign(splitId, vanA, vanA);
    const colOut = await room.addUnit("COL-OUT");
    const drpRes = await room.addUnit("DRP-RES");
    await reserve(app, splitId, colOut.sku, "17 Dec 26");
    await checkOut(app, splitId, colOut.sku, "17 Dec 26");
    await reserve(app, splitId, drpRes.sku, "19 Dec 26");
    const splitSheet = await driverA.get(SHEET);
    expectIncludesAll(splitSheet.html, [
      "COL-OUT",
      "DRP-RES",
      t("stock.booking.return"),
      t("stock.item.event.check_out"),
    ]);
    expect(splitSheet.html).not.toContain("</div>null");
    const splitCollectFields = (
      await handoverForm(app, splitId, colOut.sku, room.bin.id, "17 Dec 26")
    ).fields;
    const splitDropFields = await readHandoverFields(
      app,
      splitId,
      drpRes.sku,
      "19 Dec 26",
    );
    const splitReturnForm = selectForm(splitSheet, t("stock.booking.return"));
    expect(
      Object.fromEntries(selectedEntries(splitReturnForm)).reservationId,
    ).toBe(splitCollectFields.reservationId);
    const splitCheckOutForm = selectForm(
      splitSheet,
      t("stock.item.event.check_out"),
    );
    expect(
      Object.fromEntries(selectedEntries(splitCheckOutForm)).reservationId,
    ).toBe(splitDropFields.reservationId);

    // Read-only mode hides stock forms and blocks direct POST /admin/deliveries/stock.
    const roParams = Object.fromEntries(selectedEntries(splitCheckOutForm));
    {
      using _ro = withEnv(READ_ONLY_ENV);
      const readOnlySheet = await driverA.get(SHEET);
      expect(readOnlySheet.status).toBe(200);
      expect(readOnlySheet.html).not.toContain(
        'action="/admin/deliveries/stock"',
      );
      const blockedRoPost = await driverA.postRaw(STOCK_POST, roParams);
      expect(blockedRoPost.status).toBe(302);
      expect(redirectOf(blockedRoPost)).toBe("/read-only");
    }
    await expectUnchangedReservation(
      app,
      splitId,
      drpRes.sku,
      splitDropFields,
      "19 Dec 26",
    );
  });
});
