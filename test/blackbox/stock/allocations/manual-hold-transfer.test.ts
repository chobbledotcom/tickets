import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import * as v from "valibot";
import { t } from "#i18n";
import { WarehouseInspectResponseSchema } from "#shared/admin-api-stock.ts";
import { stockAllocationApi } from "#shared/admin-api-stock-allocations.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StockHoldRowSchema } from "#shared/stock/hold-wire.ts";
import { createSessionApi } from "#test/blackbox/api.ts";
import {
  type App,
  createApp,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { followTo, READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import {
  ALLOC_PATH,
  allocationConflict,
  hire,
  linkItemListing,
  pressStock,
  SAT,
  SUN,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { expectStockReplay } from "#test/blackbox/stock/allocations/replay.ts";
import {
  expectHoldLocation,
  expectSaturdayShortage,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import { LIST, PATH } from "#test/blackbox/stock/items.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

const TRANSFER_API = `${ALLOC_PATH}/transfer-hold`;
const FRI = "2026-12-18";

type Hold = v.InferOutput<typeof StockHoldRowSchema>;

const transferPath = (hold: Hold) =>
  `${LIST}/${hold.stock_item_id}/transfer-hold?holdId=${hold.id}`;

const scannerCsrfApi = async (app: App) => {
  const page = await app.get("/admin/stock/scanner");
  const csrf = requireValue(
    page.html.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1],
    "Expected a scanner token",
  );
  return createSessionApi(inProcess, app.cookieHeader(), csrf);
};

const transferBody = (
  hold: Hold,
  revision: number,
  booking: { attendeeId: number; listingAttendeeId: number },
) => ({
  attendee_id: booking.attendeeId,
  expected_dates: { end_day: SUN, start_day: SAT },
  expected_order_quantity: 1,
  hold_id: hold.id,
  hold_revision: hold.revision,
  idempotency_key: `transfer-${hold.id}`,
  include_kit: false,
  kind: "transfer_hold" as const,
  listing_attendee_id: booking.listingAttendeeId,
  quantity: hold.quantity,
  revision,
  stock_item_id: hold.stock_item_id,
});

describeWithEnv("blackbox > stock manual hold transfer", { db: true }, () => {
  it("blocks assignment on held dates and hides the recipient from scanners", async () => {
    using _clock = new FakeTime(`${FRI}T12:00:00Z`);
    const room = await hire("PA Hire");
    const held = await room.unit("PA-01", { name: "PA Speaker" });
    const otherDay = await room.unit("PA-02", { name: "Spare Speaker" });
    await linkItemListing(room.api, held.id, room.daily.id, 1);
    const alice = await room.book("Alice", SAT);
    const bob = await room.book("Bob", SUN);
    const item = await room.current(held);
    const hold = await placeHold(room.api, item, "Stage crew", SAT);
    await room.reserve(bob, otherDay);

    for (const status of ["reserved", "checked_out"] as const) {
      const attempt = await room.request(alice, held, { status });
      expect(allocationConflict(attempt).code).toBe("manual_hold");
    }

    expect((await room.reserve(alice, otherDay)).status).toBe("reserved");

    const forecast = await expectSaturdayShortage(room.api);
    expect(forecast.days[1]?.resources[0]).toMatchObject({
      needed: 1,
      shortage: 0,
      usable_supply: 1,
    });

    const stockPage = await room.app.get(`${alice.path}/stock`);
    expect(stockPage.status).toBe(200);
    expectIncludesAll(stockPage.html, [
      hold.held_for,
      `holdId=${hold.id}`,
      t("stock.allocation.transfer_hold_action"),
      t("stock.hold.release"),
    ]);
    expectHoldLocation(stockPage, hold.held_for, item.location_id);
    expect(stockPage.html).not.toContain(`<option value="${held.id}"`);

    const session = await createTestScannerSession();
    const scanner = createApp(inProcess, session.cookie);
    for (const [id, quantity] of [
      [held.id, 1],
      [otherDay.id, 0],
    ] as const) {
      const page = await scanner.get(
        `/api/admin/warehouse/inspect?kind=stock_item&id=${id}`,
      );
      expect(page.html).not.toContain(hold.held_for);
      expect(page.html).not.toContain("held_for");
      const body = JSON.parse(page.html);
      const result = v.parse(WarehouseInspectResponseSchema, body);
      expect(result).toMatchObject({
        held_quantity: quantity,
        kind: "stock_item",
      });
    }

    {
      using _readOnly = withEnv(READ_ONLY_ENV);
      expect((await room.app.get(`${alice.path}/stock`)).status).toBe(200);
      const readOnlyItem = await room.app.get(`/admin/stock/items/${held.id}`);
      expect(readOnlyItem.status).toBe(200);
      expect(readOnlyItem.html).not.toContain(
        t("stock.allocation.transfer_hold_action"),
      );
      expect(readOnlyItem.html).not.toContain(t("stock.hold.release"));
    }

    const released = await pressStock(
      room.app,
      stockPage,
      t("stock.hold.release"),
    );
    expect(released.status).toBe(302);
    expect(released.location).toContain(`${alice.path}/stock?flash=`);
    expect(await room.current(held)).toEqual(item);
    expect((await room.reserve(alice, held)).status).toBe("reserved");
  });

  it("keeps a blocked kit intact and replays a cancelled transfer after expiry", async () => {
    using clock = new FakeTime(`${SAT}T23:59:59Z`);
    const room = await hire("Festival Sound");
    const speaker = await room.unit("SPK-01", { name: "Main Speaker" });
    const cable = await room.unit("CBL-01", {
      item_kind: "accessory",
      name: "Power Cable",
    });
    await room.requireAccessory(speaker, cable);
    const alice = await room.book("Alice", SAT);
    const item = await room.current(speaker);
    const held = await placeHold(room.api, item, "Alice", SAT);
    const lead = await placeHold(room.api, cable, "Lighting", SAT);
    const payload = {
      ...transferBody(held, item.revision, alice),
      include_kit: true,
    };
    const send = (changes: Record<string, unknown>) =>
      room.api.post(TRANSFER_API, { ...payload, ...changes });

    // A complete kit on the shelf still needs permission to use the cable.
    await room.api.put("/api/admin/warehouse/settings", {
      reserved_ready_for_kit: true,
    });
    expect(allocationConflict(await send({}))).toMatchObject({
      blockers: [{ reason: "manual_hold", sku: "CBL-01" }],
      code: "kit_blocked",
    });
    expect(await room.current(speaker)).toEqual({
      ...item,
      status: "reserved",
    });
    expect((await room.current(cable)).status).toBe("reserved");
    expect(await room.list()).toEqual([]);

    const scannerSession = await createTestScannerSession();
    const scanner = createApp(inProcess, scannerSession.cookie);
    const scannerApi = await scannerCsrfApi(scanner);
    expect((await scanner.get(transferPath(held))).status).toBe(403);
    expect((await scannerApi.post(TRANSFER_API, payload)).status).toBe(403);

    const drifted = await send({ expected_order_quantity: 2 });
    expect(allocationConflict(drifted)).toMatchObject({
      code: "order_changed",
      current_dates: { end_day: SUN, start_day: SAT },
      current_order_quantity: 1,
      expected_order_quantity: 2,
    });

    for (const invalid of [
      { revision: undefined },
      { hold_id: undefined },
      { hold_revision: undefined },
      { status: "checked_out" },
    ]) {
      expect((await send(invalid)).status).toBe(400);
    }
    const wrongItem = await send({ hold_id: lead.id });
    expect(allocationConflict(wrongItem).code).toBe("not_manual_hold");
    const stale = await send({ hold_revision: held.revision + 1 });
    expect(allocationConflict(stale).code).toBe("stale");
    expect(await room.list()).toEqual([]);

    expect((await releaseHold(room.api, lead)).status).toBe(200);
    const manager = createApp(inProcess, await createTestManagerSession());
    const managerApi = await scannerCsrfApi(manager);
    const first = wireAnswer(
      await managerApi.post(TRANSFER_API, payload),
      stockAllocationApi.createResponseSchema,
      201,
    );
    expect(first.replayed).toBe(false);
    expect(first.accessory_allocations).toMatchObject([
      { quantity: 1, status: "reserved", stock_item_id: cable.id },
    ]);
    expect(await room.current(speaker)).toMatchObject({
      revision: item.revision + 1,
      status: "reserved",
    });
    const mismatch = await send({ include_kit: false });
    expect(allocationConflict(mismatch).code).toBe("idempotency_conflict");
    const assign = await room.request(alice, speaker, {
      idempotency_key: payload.idempotency_key,
      status: "reserved",
    });
    expect(allocationConflict(assign).code).toBe("idempotency_conflict");

    const { allocation } = await room.move(first.allocation, "cancel");
    expect((await room.current(speaker)).status).toBe("available");
    const spare = await room.unit("SPK-02");
    const expired = await placeHold(room.api, spare, "Bob", SAT);
    const rows = await room.list();
    clock.tick(2_000);
    const late = await room.api.post(
      TRANSFER_API,
      transferBody(expired, spare.revision, alice),
    );
    expect(allocationConflict(late).code).toBe("not_manual_hold");
    const replay = wireAnswer(
      await send({}),
      stockAllocationApi.createResponseSchema,
    );
    expect(replay.replayed).toBe(true);
    expect(replay.allocation).toEqual(allocation);
    expect(replay.allocation.status).toBe("cancelled");
    expect(replay.accessory_allocations).toEqual(first.accessory_allocations);
    expect(await room.list()).toEqual(rows);
  });

  it("preserves another order and lets only release or transfer take the same hold", async () => {
    using _clock = new FakeTime(`${FRI}T12:00:00Z`);
    const room = await hire("Weekend sound");
    const speaker = await room.unit("SPK-01");
    const alice = await room.book("Alice", SAT);
    const dave = await room.book("Dave", SUN);
    const held = await placeHold(room.api, speaker, "Alice", SAT);
    const payload = transferBody(held, speaker.revision, alice);
    const first = wireAnswer(
      await room.api.post(TRANSFER_API, payload),
      stockAllocationApi.createResponseSchema,
      201,
    );
    const daveHold = await room.reserve(dave, speaker);
    await room.move(first.allocation, "cancel");
    expect((await room.current(speaker)).status).toBe("reserved");
    await room.move(daveHold, "cancel");
    const item = await room.current(speaker);
    expect(item.status).toBe("available");
    const next = await placeHold(room.api, item, "Crew", SAT);
    const mismatch = await room.api.post(TRANSFER_API, {
      ...payload,
      hold_id: next.id,
    });
    expect(allocationConflict(mismatch).code).toBe("idempotency_conflict");
    const [transfer, release] = await Promise.all([
      room.api.post(TRANSFER_API, transferBody(next, item.revision, alice)),
      releaseHold(room.api, next),
    ]);
    const active = await room.list("?status=reserved");
    expect([
      [201, 409, 1, "reserved"],
      [409, 200, 0, "available"],
    ]).toContainEqual([
      transfer.status,
      release.status,
      active.length,
      (await room.current(speaker)).status,
    ]);
    expect((await room.app.get(transferPath(next))).status).toBe(302);
  });

  it("excludes only the selected hold when the hire extends past its last day", async () => {
    using _clock = new FakeTime(`${FRI}T12:00:00Z`);
    const room = await hire("Cable hire");
    const cables = await room.bulk("CBL", 4);
    const alice = await room.book("Alice", SAT);
    const bob = await room.book("Bob", SAT);
    const short = await placeHold(room.api, cables, "Crew", FRI, 2);
    const other = await placeHold(room.api, cables, "Lighting", SAT, 1);
    await room.reserve(bob, cables, 2);
    const item = await room.current(cables);
    const body = transferBody(short, item.revision, alice);
    const rejected = await room.api.post(TRANSFER_API, body);
    expect(allocationConflict(rejected)).toMatchObject({
      available: 1,
      code: "insufficient_quantity",
      conflict_day: SAT,
      requested: 2,
    });
    expect((await releaseHold(room.api, other)).status).toBe(200);
    const result = wireAnswer(
      await room.api.post(TRANSFER_API, body),
      stockAllocationApi.createResponseSchema,
      201,
    );
    expect(result.allocation).toMatchObject({
      listing_attendee_id: alice.listingAttendeeId,
      quantity: 2,
      status: "reserved",
    });
  });

  it("handles bulk holds, undated orders, overview picker, HTML confirmation, and manual checkout", async () => {
    using _clock = new FakeTime(`${FRI}T12:00:00Z`);
    const room = await hire("Stage Pack");
    const cables = await room.bulk("CBL-BULK", 4, { name: "Bulk Cables" });
    const unit = await room.unit("MIC-01", { name: "Stage Mic" });
    const undatedListing = await addListing(room.api, {
      listing_type: "standard",
      max_attendees: 10,
      max_quantity: 5,
      name: "Open Hire",
    });

    const heldBulk = await placeHold(room.api, cables, "Crew", SAT, 2);
    const bulkTransferPath = `${LIST}/${cables.id}/transfer-hold`;
    const pickPath = transferPath(heldBulk);
    await followTo(
      room.app,
      await room.app.get(bulkTransferPath),
      `${LIST}/${cables.id}`,
      t("stock.allocation.error.not_manual_hold"),
      "error",
    );
    const noOrdersPage = await room.app.get(pickPath);
    expect(noOrdersPage.status).toBe(200);
    expect(noOrdersPage.html).toContain(
      t("stock.allocation.transfer_hold_no_orders"),
    );

    const openBuyer = await room.book("Open Buyer", undatedListing);
    const overview = await room.app.get(`${LIST}/${cables.id}`);
    expectIncludesAll(overview.html, [
      t("stock.hold.held_for"),
      heldBulk.held_for,
      pickPath,
      t("stock.allocation.transfer_hold_action"),
    ]);

    const pickPage = await room.app.get(pickPath);
    expectIncludesAll(pickPage.html, ["Open Buyer", heldBulk.held_for]);
    const target = `&attendeeId=${openBuyer.attendeeId}&listingAttendeeId=${openBuyer.listingAttendeeId}`;
    const confirmPath = pickPath + target;
    const confirmPage = await room.app.get(confirmPath);
    expect(confirmPage.status).toBe(200);
    expectIncludesAll(confirmPage.html, [
      "CBL-BULK",
      "Open Buyer",
      heldBulk.held_for,
      heldBulk.last_day,
      t("stock.allocation.undated"),
      t("stock.allocation.transfer_hold_explain"),
    ]);

    const label = t("stock.allocation.transfer_hold_confirm");
    const confirmTransfer = (page: Page, extra?: Record<string, string>) =>
      pressStock(room.app, page, label, extra);

    for (const [extra, expectedText] of [
      [{ quantity: "0" }, t("stock.kit.quantity_invalid")],
      [{ quantity: "1" }, t("stock.item.error.stale")],
      [{ quantity: "3" }, t("stock.item.error.stale")],
      [{ expectedOrderQuantity: "9" }, t("stock.allocation.undated")],
      [
        { expectedDated: "1", expectedEndDay: SUN, expectedStartDay: SAT },
        t("stock.allocation.undated"),
      ],
      [{ expectedDated: "" }, t("stock.allocation.error.invalid_request")],
    ] as const) {
      await followTo(
        room.app,
        await confirmTransfer(confirmPage, extra),
        bulkTransferPath,
        expectedText,
        "error",
      );
      expect(await room.list()).toEqual([]);
    }

    const transfer = () => confirmTransfer(confirmPage);
    await followTo(
      room.app,
      await transfer(),
      `/admin/stock/items/${cables.id}`,
      t("stock.allocation.success.transferred"),
    );
    expect((await room.current(cables)).status).toBe("available");
    const transferred = await room.list(`?stock_item_id=${cables.id}`);
    expect(transferred).toMatchObject([{ quantity: 2, status: "reserved" }]);
    await room.move(
      requireValue(transferred[0], "Expected the transferred hold"),
      "cancel",
    );
    const released = await room.current(cables);
    await expectStockReplay(
      room,
      transfer,
      "This hold was transferred earlier. Current status on the order: Cancelled.",
    );
    expect(await room.current(cables)).toEqual(released);

    const missing = await room.app.get(
      `${LIST}/999999/transfer-hold?holdId=${heldBulk.id}`,
    );
    expect(missing.status).toBe(404);
    expect((await room.app.get(confirmPath)).status).toBe(302);
    expect((await room.app.get(pickPath)).status).toBe(302);
    const heldUnit = await placeHold(room.api, unit, "Stage", SUN);
    const unitPath = transferPath(heldUnit);
    const missingBooking = await room.app.get(
      `${unitPath}&attendeeId=${openBuyer.attendeeId}&listingAttendeeId=999999`,
    );
    expect(missingBooking.status).toBe(302);
    const unitConfirm = await room.app.get(unitPath + target);
    expect(unitConfirm.status).toBe(200);
    const unitUrl = `${LIST}/${unit.id}`;
    const unitTransferPath = `${unitUrl}/transfer-hold`;
    for (const [extra, msg] of [
      [{ holdId: "" }, t("stock.allocation.error.invalid_request")],
      [{ attendeeId: "" }, t("stock.allocation.error.invalid_request")],
      [
        { listingAttendeeId: "999999" },
        t("stock.allocation.error.booking_missing"),
      ],
    ] as const) {
      await followTo(
        room.app,
        await confirmTransfer(unitConfirm, extra),
        unitUrl,
        msg,
        "error",
      );
    }
    const renamed = await room.api.put(`${PATH}/${unit.id}`, {
      name: "Renamed Held Unit",
      revision: unit.revision,
    });
    expect(renamed.status).toBe(200);
    await followTo(
      room.app,
      await confirmTransfer(unitConfirm),
      unitTransferPath,
      t("stock.item.error.stale"),
      "error",
    );
    expect((await releaseHold(room.api, heldUnit)).status).toBe(200);
    const releasedUnit = await room.current(unit);
    await followTo(
      room.app,
      await confirmTransfer(unitConfirm, {
        revision: String(releasedUnit.revision),
      }),
      unitUrl,
      t("stock.allocation.error.not_manual_hold"),
      "error",
    );
    expect(await room.list(`?stock_item_id=${unit.id}`)).toEqual([]);
    const checkedOut = await room.itemEvent(unit, "check_out");
    const checkedIn = await room.itemEvent(checkedOut, "check_in");
    expect(checkedIn.status).toBe("available");
  });
});
