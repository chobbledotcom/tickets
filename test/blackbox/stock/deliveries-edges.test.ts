/** Black-box edge-case tests for delivery run sheet stock handover. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { addDays } from "#shared/dates/index.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { followed, formToken, toggleFeature } from "#test/blackbox/settings.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { regionOutOf } from "#test-utils/test-browser/parsing.ts";
import {
  expectUnchangedReservation,
  pressForm,
  setupDeliveryRoom,
} from "./deliveries.ts";
import { handoverForm } from "./handover.ts";
import { disableBeforeWrite } from "./holds.ts";
import { addBulkItem } from "./items.ts";
import { addLocation } from "./locations.ts";
import { reserve, reserveForm } from "./reservations.ts";

const SHEET = "/admin/deliveries";
const STOCK_POST = "/admin/deliveries/stock";
const TODAY = parseDateStringOrThrow("2026-12-18", "test date");
const YESTERDAY = addDays(TODAY, -1);

const setup = async () => {
  const room = await setupDeliveryRoom("Edge Rig", ["Edge Van", "Other Van"]);
  const van = requireValue(room.vans[0], "van");
  const otherVan = requireValue(room.vans[1], "otherVan");
  const driver = requireValue(room.drivers[0], "driver");
  const otherDriver = requireValue(room.drivers[1], "otherDriver");
  return {
    ...room,
    assign: (id: number, start = van, end = start) =>
      room.assign(id, start, end),
    book: (name: string, date = TODAY, durationDays = 1) =>
      room.book(name, date, durationDays),
    driver,
    otherDriver,
    otherVan,
    van,
  };
};

describeWithEnv("delivery run sheet stock edge cases", { db: true }, () => {
  it("handles bulk return, overload amber warning, duplicate target refusal, and mid-flight warehouse disable", async () => {
    using _clock = new FakeTime("2026-12-18T09:00:00Z");
    const room = await setup();
    const { api, app, assign, book, driver, otherDriver, otherVan, van } = room;

    // Bin with low weight limit so returning triggers an overload warning.
    const tightBin = await addLocation(api, ["bin", "TIGHT"], {
      max_weight_g: 100,
      name: "Tight Bin",
    });
    const heavy = await room.addUnit("HVY-1", {
      name: "Heavy Box",
      weight_g: 250,
    });
    const b1 = await addBulkItem(room, { quantity: 4, sku: "BLK-1" });
    const b2 = await addBulkItem(room, { quantity: 4, sku: "BLK-2" });

    const order = await book("Edge Customer");
    await assign(order);
    await reserve(app, order, heavy.sku);
    for (const batch of [b1, b2]) {
      const rf = await reserveForm(app, order, batch.sku);
      expect(
        (await app.postRaw(rf.path, { ...rf.fields, quantity: "2" })).status,
      ).toBe(302);
    }

    // Check out all 3 reservations together.
    const outSent = await pressForm(
      driver,
      SHEET,
      t("stock.custody.checkout_all", { count: "3" }),
    );
    expect((await followed(driver, outSent)).html).toContain(
      t("stock.custody.bulk_out", { count: 3 }),
    );

    // Return heavy serialized unit into Tight Bin -> amber warning flash.
    const unitSent = await pressForm(driver, SHEET, t("stock.booking.return"), {
      destination: JSON.stringify([tightBin.id, tightBin.path]),
    });
    const unitPage = await followed(driver, unitSent);
    const warningBanner = regionOutOf(
      unitPage.html,
      'class="warning"',
      "</",
      "warning flash",
    );
    expectIncludesAll(warningBanner, [
      t("stock.custody.back", { bin: tightBin.path, name: heavy.name }),
      t("stock.custody.warning", { paths: tightBin.path }),
    ]);

    // Bulk return the 2 batches together.
    const retSent = await pressForm(
      driver,
      SHEET,
      t("stock.custody.return_all", { count: "2" }),
    );
    expect((await followed(driver, retSent)).html).toContain(
      t("stock.custody.bulk_back", { count: 2 }),
    );

    // Duplicate reservationId in bulk_handover returns conflict with zero writes.
    const dupOrder = await book("Dup Customer");
    await assign(dupOrder);
    const dupUnit = await room.addUnit("DUP-1", { name: "Dup Unit" });
    await reserve(app, dupOrder, dupUnit.sku);
    const { fields } = await handoverForm(app, dupOrder, dupUnit.sku);
    const target = {
      itemRevision: Number(requireValue(fields.itemRevision, "itemRevision")),
      reservationId: Number(
        requireValue(fields.reservationId, "reservationId"),
      ),
      revision: Number(requireValue(fields.revision, "revision")),
    };
    const csrf = await formToken(driver, SHEET);
    const dupPost = await driver.postRaw(STOCK_POST, {
      action: "bulk_handover",
      csrfToken: csrf,
      date: TODAY,
      event: "check_out",
      targets: JSON.stringify([target, target]),
    });
    expect((await followed(driver, dupPost)).html).toContain(
      t("stock.custody.conflict"),
    );
    await expectUnchangedReservation(app, dupOrder, dupUnit.sku, fields);

    // Past forged date rejected for agents with zero writes.
    const pastPost = await driver.postRaw(STOCK_POST, {
      action: "check_out",
      csrfToken: csrf,
      date: YESTERDAY,
      itemRevision: String(target.itemRevision),
      reservationId: String(target.reservationId),
      revision: String(target.revision),
    });
    expect((await followed(driver, pastPost)).html).toContain(
      t("deliveries.invalid_request"),
    );
    await expectUnchangedReservation(app, dupOrder, dupUnit.sku, fields);

    // Mixed owned + foreign bulk_handover refused with zero writes on either.
    const splitOrder = await book("Cross Driver", TODAY, 2);
    await assign(splitOrder, otherVan, van);
    const splitUnit = await room.addUnit("XDRV-1", { name: "Cross Unit" });
    await reserve(app, splitOrder, splitUnit.sku);
    const splitFields = (await handoverForm(app, splitOrder, splitUnit.sku))
      .fields;
    const foreignTarget = {
      itemRevision: Number(
        requireValue(splitFields.itemRevision, "itemRevision"),
      ),
      reservationId: Number(
        requireValue(splitFields.reservationId, "reservationId"),
      ),
      revision: Number(requireValue(splitFields.revision, "revision")),
    };
    const otherCsrf = await formToken(otherDriver, SHEET);
    const otherReturn = await otherDriver.postRaw(STOCK_POST, {
      action: "return",
      csrfToken: otherCsrf,
      date: TODAY,
      destination: JSON.stringify([room.bin.id, room.bin.path]),
      itemRevision: String(foreignTarget.itemRevision),
      reservationId: String(foreignTarget.reservationId),
      revision: String(foreignTarget.revision),
    });
    expect((await followed(otherDriver, otherReturn)).html).toContain(
      t("deliveries.not_yours"),
    );
    const driverOut = await driver.postRaw(STOCK_POST, {
      action: "check_out",
      csrfToken: csrf,
      date: TODAY,
      itemRevision: String(foreignTarget.itemRevision),
      reservationId: String(foreignTarget.reservationId),
      revision: String(foreignTarget.revision),
    });
    expect((await followed(driver, driverOut)).html).toContain(
      t("deliveries.not_yours"),
    );
    const mixed = await driver.postRaw(STOCK_POST, {
      action: "bulk_handover",
      csrfToken: csrf,
      date: TODAY,
      event: "check_out",
      targets: JSON.stringify([target, foreignTarget]),
    });
    expect((await followed(driver, mixed)).html).toContain(
      t("deliveries.not_yours"),
    );
    await expectUnchangedReservation(app, dupOrder, dupUnit.sku, fields);
    await expectUnchangedReservation(
      app,
      splitOrder,
      splitUnit.sku,
      splitFields,
    );

    // Mid-flight warehouse disable covers warehouse_disabled outcome cleanly.
    {
      using _off = disableBeforeWrite();
      const race = await driver.postRaw(STOCK_POST, {
        action: "check_out",
        csrfToken: csrf,
        date: TODAY,
        itemRevision: String(target.itemRevision),
        reservationId: String(target.reservationId),
        revision: String(target.revision),
      });
      expect((await followed(driver, race)).html).toContain(
        t("stock.hold.error.warehouse_disabled"),
      );
    }
    await toggleFeature(app, await formToken(app), "warehouse", true);
    await expectUnchangedReservation(app, dupOrder, dupUnit.sku, fields);
  });

  it("omits stock section on GET /admin/deliveries when warehouse is off", async () => {
    using _clock = new FakeTime("2026-12-18T09:00:00Z");
    const room = await setup();
    const { app, assign, book, driver } = room;
    const order = await book("No Warehouse Job");
    await assign(order);
    await toggleFeature(app, await formToken(app), "warehouse", false);
    const sheet = await driver.get(SHEET);
    expect(sheet.status).toBe(200);
    expect(sheet.html).toContain("No Warehouse Job");
    expectExcludesAll(sheet.html, [
      'action="/admin/deliveries/stock"',
      "<strong>Stock:</strong>",
    ]);
  });
});
