import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import * as v from "valibot";
import { t } from "#i18n";
import { WarehouseInspectResponseSchema } from "#shared/admin-api-stock.ts";
import { stockAllocationApi } from "#shared/admin-api-stock-allocations.ts";
import { requireValue } from "#shared/required-value.ts";
import { createSessionApi } from "#test/blackbox/api.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { followTo, READ_ONLY_ENV } from "#test/blackbox/settings.ts";
import {
  ALLOC_PATH,
  allocationConflict,
  hire,
  linkItemListing,
  pressStock,
  readForecast,
  SAT,
  SUN,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { expectStockReplay } from "#test/blackbox/stock/allocations/replay.ts";
import { moveItem, PATH } from "#test/blackbox/stock/items.ts";
import { raced } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestScannerSession } from "#test-utils/role-sessions.ts";
import { createTestManagerSession } from "#test-utils/session.ts";

const TRANSFER_API = `${ALLOC_PATH}/transfer-hold`;

const scannerCsrfApi = async (app: App) => {
  const page = await app.get("/admin/stock/scanner");
  const csrf =
    page.html.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1] ?? "";
  return createSessionApi(inProcess, app.cookieHeader(), csrf);
};

const transferBody = (
  item: { id: number; revision: number },
  booking: { attendeeId: number; listingAttendeeId: number },
  overrides: Record<string, unknown> = {},
) => ({
  attendee_id: booking.attendeeId,
  expected_dates: { end_day: SUN, start_day: SAT },
  expected_order_quantity: 1,
  idempotency_key: `transfer-${item.id}-${booking.listingAttendeeId}`,
  include_kit: false,
  kind: "transfer_hold" as const,
  listing_attendee_id: booking.listingAttendeeId,
  quantity: 1,
  revision: item.revision,
  stock_item_id: item.id,
  ...overrides,
});

describeWithEnv("blackbox > stock manual hold transfer", { db: true }, () => {
  it("blocks ordinary order assignment and forecast supply, but allows out-of-range order holds", async () => {
    const room = await hire("PA Hire");
    const held = await room.unit("PA-01", { name: "PA Speaker" });
    const otherDay = await room.unit("PA-02", { name: "Spare Speaker" });
    await linkItemListing(room.api, held.id, room.daily.id, 1);
    const alice = await room.book("Alice", SAT);
    const bob = await room.book("Bob", SUN);
    const heldRow = await room.itemEvent(held, "reserve");
    await room.reserve(bob, otherDay);

    expect(
      allocationConflict(
        await room.request(alice, held, { status: "reserved" }),
      ),
    ).toMatchObject({ code: "manual_hold" });
    expect(
      allocationConflict(
        await room.request(alice, held, { status: "checked_out" }),
      ),
    ).toMatchObject({ code: "manual_hold" });

    // An order hold on Sunday must NOT be mistaken for a manual hold on Saturday.
    const onOtherDay = await room.reserve(alice, otherDay);
    expect(onOtherDay.status).toBe("reserved");

    const forecast = await readForecast(room.api, `?from=${SAT}&to=${SUN}`);
    expect(forecast.days[0]?.resources[0]).toMatchObject({
      needed: 1,
      shortage: 1,
      usable_supply: 0,
    });

    const stockPage = await room.app.get(`${alice.path}/stock`);
    expect(stockPage.status).toBe(200);
    expect(stockPage.html).toContain(
      t("stock.allocation.transfer_hold_action"),
    );
    expect(stockPage.html).toContain(t("stock.item.event.release"));
    expect(stockPage.html).not.toContain(`<option value="${held.id}"`);

    const scanner = createApp(
      inProcess,
      (await createTestScannerSession()).cookie,
    );
    const heldInspect = v.parse(
      WarehouseInspectResponseSchema,
      JSON.parse(
        (
          await scanner.get(
            `/api/admin/warehouse/inspect?kind=stock_item&id=${held.id}`,
          )
        ).html,
      ),
    );
    expect(heldInspect).toMatchObject({
      kind: "stock_item",
      manual_hold: true,
    });
    const orderInspect = v.parse(
      WarehouseInspectResponseSchema,
      JSON.parse(
        (
          await scanner.get(
            `/api/admin/warehouse/inspect?kind=stock_item&id=${otherDay.id}`,
          )
        ).html,
      ),
    );
    expect(orderInspect).toMatchObject({
      kind: "stock_item",
      manual_hold: false,
    });

    // Read-only mode blocks the Stock write tab and hides item transfer/release actions.
    {
      using _readOnly = withEnv(READ_ONLY_ENV);
      expect((await room.app.get(`${alice.path}/stock`)).status).toBe(302);
      const readOnlyItem = await room.app.get(`/admin/stock/items/${held.id}`);
      expect(readOnlyItem.status).toBe(200);
      expect(readOnlyItem.html).not.toContain(
        t("stock.allocation.transfer_hold_action"),
      );
      expect(readOnlyItem.html).not.toContain(t("stock.item.event.release"));
    }

    // Releasing directly from the Attendee Stock tab returns to that tab.
    const released = await pressStock(
      room.app,
      stockPage,
      t("stock.item.event.release"),
    );
    expect(released.status).toBe(302);
    expect(released.location).toContain(`${alice.path}/stock?flash=`);
    expect((await room.current(heldRow)).status).toBe("available");
  });

  it("transfers manual holds atomically via API with kit, drift, replay, race, and permission checks", async () => {
    const room = await hire("Festival Sound");
    const speaker = await room.unit("SPK-01", { name: "Main Speaker" });
    const cable = await room.unit("CBL-01", {
      item_kind: "accessory",
      name: "Power Cable",
    });
    await room.requireAccessory(speaker, cable);
    const alice = await room.book("Alice", SAT);
    const dave = await room.book("Dave", SUN);

    const heldSpeaker = await room.itemEvent(speaker, "reserve");
    await room.itemEvent(cable, "reserve");

    // Reserved-accessory setting affects physical kit readiness, not allocation authority.
    await room.api.put("/api/admin/warehouse/settings", {
      reserved_ready_for_kit: true,
    });
    const kitHeld = await room.api.post(
      TRANSFER_API,
      transferBody(heldSpeaker, alice, { include_kit: true }),
    );
    expect(allocationConflict(kitHeld)).toMatchObject({
      blockers: [{ reason: "manual_hold", sku: "CBL-01" }],
      code: "kit_blocked",
    });
    expect((await room.current(speaker)).status).toBe("reserved");
    expect((await room.current(cable)).status).toBe("reserved");
    expect(await room.list()).toEqual([]);

    // Door staff cannot transfer a manual hold over API or HTML.
    const scannerSession = await createTestScannerSession();
    const scanner = createApp(inProcess, scannerSession.cookie);
    const scannerApi = await scannerCsrfApi(scanner);
    expect(
      (await scanner.get(`/admin/stock/items/${speaker.id}/transfer-hold`))
        .status,
    ).toBe(403);
    expect(
      (await scannerApi.post(TRANSFER_API, transferBody(heldSpeaker, alice)))
        .status,
    ).toBe(403);

    // Order drift (changed dates or order quantity) is refused with old and current facts.
    const drifted = await room.api.post(
      TRANSFER_API,
      transferBody(heldSpeaker, alice, { expected_order_quantity: 2 }),
    );
    expect(allocationConflict(drifted)).toMatchObject({
      code: "order_changed",
      current_dates: { end_day: SUN, start_day: SAT },
      current_order_quantity: 1,
      expected_order_quantity: 2,
    });

    // Near-miss JSON payloads (missing revision or forbidden extra keys) return 400 and preserve hold.
    const { revision: _rev, ...missingRev } = transferBody(heldSpeaker, alice);
    expect((await room.api.post(TRANSFER_API, missingRev)).status).toBe(400);
    expect(
      (
        await room.api.post(TRANSFER_API, {
          ...transferBody(heldSpeaker, alice),
          status: "checked_out",
        })
      ).status,
    ).toBe(400);
    expect((await room.current(speaker)).status).toBe("reserved");

    // Release cable, then transfer speaker + cable atomically as manager.
    await room.itemEvent(cable, "release");
    const manager = createApp(inProcess, await createTestManagerSession());
    const managerApi = await scannerCsrfApi(manager);
    const payload = transferBody(heldSpeaker, alice, {
      idempotency_key: "transfer-kit-1",
      include_kit: true,
    });
    const first = wireAnswer(
      await managerApi.post(TRANSFER_API, payload),
      stockAllocationApi.createResponseSchema,
      201,
    );
    expect(first.replayed).toBe(false);
    expect(first.accessory_allocations).toHaveLength(1);
    expect((await room.current(speaker)).status).toBe("reserved");
    expect((await room.current(speaker)).revision).toBe(
      heldSpeaker.revision + 1,
    );

    // Exact replay succeeds (200) even after item revision advanced; mismatched key conflicts.
    const replay = wireAnswer(
      await room.api.post(TRANSFER_API, payload),
      stockAllocationApi.createResponseSchema,
      200,
    );
    expect(replay.replayed).toBe(true);
    expect(replay.allocation.id).toBe(first.allocation.id);
    expect(
      allocationConflict(
        await room.api.post(TRANSFER_API, {
          ...payload,
          include_kit: false,
        }),
      ),
    ).toMatchObject({ code: "idempotency_conflict" });
    expect(
      allocationConflict(
        await room.request(alice, speaker, {
          idempotency_key: "transfer-kit-1",
          status: "reserved",
        }),
      ),
    ).toMatchObject({ code: "idempotency_conflict" });

    // Cancel Alice's transferred hold -> Available (never recreates manual hold).
    await room.move(first.allocation, "cancel");
    expect((await room.current(speaker)).status).toBe("available");

    // Re-reserve manually, transfer to Alice, add Dave on Sunday -> cancel Alice leaves Reserved.
    const heldAgain = await room.itemEvent(speaker, "reserve");
    const second = wireAnswer(
      await room.api.post(
        TRANSFER_API,
        transferBody(heldAgain, alice, { idempotency_key: "transfer-unit-2" }),
      ),
      stockAllocationApi.createResponseSchema,
      201,
    );
    const daveHold = await room.reserve(dave, speaker);
    await room.move(second.allocation, "cancel");
    expect((await room.current(speaker)).status).toBe("reserved");
    await room.move(daveHold, "cancel");
    expect((await room.current(speaker)).status).toBe("available");

    // Concurrent Transfer vs Release on the same revision: exactly one wins.
    const raceHeld = await room.itemEvent(speaker, "reserve");
    const outcomes = await raced([
      room.api.post(
        TRANSFER_API,
        transferBody(raceHeld, alice, { idempotency_key: "race-transfer" }),
      ),
      moveItem(room.api, speaker.id, "release", raceHeld.revision),
    ]);
    const statuses = outcomes.map(([status]) => status);
    expect(statuses).toContain(409);
    expect(
      statuses.filter((code) => code === 200 || code === 201),
    ).toHaveLength(1);
  });

  it("handles bulk holds, undated orders, overview picker, HTML confirmation, and manual checkout", async () => {
    const room = await hire("Stage Pack");
    const cables = await room.bulk("CBL-BULK", 4, { name: "Bulk Cables" });
    const unit = await room.unit("MIC-01", { name: "Stage Mic" });
    const undatedListing = await addListing(room.api, {
      listing_type: "standard",
      max_attendees: 10,
      max_quantity: 5,
      name: "Open Hire",
    });

    const heldBulk = await room.itemEvent(cables, "reserve");
    // Overview picker with zero orders shows empty notice.
    const noOrdersPage = await room.app.get(
      `/admin/stock/items/${cables.id}/transfer-hold`,
    );
    expect(noOrdersPage.status).toBe(200);
    expect(noOrdersPage.html).toContain(
      t("stock.allocation.transfer_hold_no_orders"),
    );

    const openBuyer = await room.book("Open Buyer", undatedListing);
    // Overview shows manual hold note and Transfer to order button.
    const overview = await room.app.get(`/admin/stock/items/${cables.id}`);
    expect(overview.html).toContain(t("stock.item.manual_hold_note"));
    expect(overview.html).toContain(t("stock.allocation.transfer_hold_action"));

    const pickPage = await room.app.get(
      `/admin/stock/items/${cables.id}/transfer-hold`,
    );
    expect(pickPage.html).toContain("Open Buyer");
    const confirmPath = `/admin/stock/items/${cables.id}/transfer-hold?attendeeId=${openBuyer.attendeeId}&listingAttendeeId=${openBuyer.listingAttendeeId}`;
    const confirmPage = await room.app.get(confirmPath);
    expect(confirmPage.status).toBe(200);
    expect(confirmPage.html).toContain("CBL-BULK");
    expect(confirmPage.html).toContain("Open Buyer");
    expect(confirmPage.html).toContain(t("stock.allocation.undated"));
    expect(confirmPage.html).toContain(
      t("stock.allocation.transfer_hold_explain"),
    );

    const bulkTransferPath = `/admin/stock/items/${cables.id}/transfer-hold`;
    const confirmTransfer = (
      page: Awaited<ReturnType<typeof room.app.get>>,
      extra?: Record<string, string>,
    ) =>
      pressStock(
        room.app,
        page,
        t("stock.allocation.transfer_hold_confirm"),
        extra,
      );

    // Invalid quantity, drifted order facts, and missing expectedDated stay on review with error.
    for (const [extra, expectedText] of [
      [{ quantity: "0" }, t("stock.kit.quantity_invalid")],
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
      expect((await room.current(heldBulk)).status).toBe("reserved");
    }

    // Confirm valid bulk transfer via HTML -> bulk becomes available + allocation reserved.
    const transfer = () => confirmTransfer(confirmPage, { quantity: "2" });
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

    // Opening transfer on a missing item, non-held item, or missing booking is handled cleanly.
    expect(
      (await room.app.get("/admin/stock/items/999999/transfer-hold")).status,
    ).toBe(404);
    const notHeldGet = await room.app.get(confirmPath);
    expect(notHeldGet.status).toBe(302);
    const notHeldOverview = await room.app.get(
      `/admin/stock/items/${cables.id}/transfer-hold`,
    );
    expect(notHeldOverview.status).toBe(302);
    const heldUnit = await room.itemEvent(unit, "reserve");
    const missingBooking = await room.app.get(
      `/admin/stock/items/${unit.id}/transfer-hold?attendeeId=${openBuyer.attendeeId}&listingAttendeeId=999999`,
    );
    expect(missingBooking.status).toBe(302);

    // Confirming a unit transfer after hold was released redirects back to item.
    const unitConfirm = await room.app.get(
      `/admin/stock/items/${unit.id}/transfer-hold?attendeeId=${openBuyer.attendeeId}&listingAttendeeId=${openBuyer.listingAttendeeId}`,
    );
    expect(unitConfirm.status).toBe(200);
    // Invalid target ids, missing bookings, stale item revision, and released holds redirect with truthful messages.
    const unitUrl = `/admin/stock/items/${unit.id}`;
    const unitTransferPath = `${unitUrl}/transfer-hold`;
    for (const [extra, dest, msg] of [
      [
        { attendeeId: "" },
        unitUrl,
        t("stock.allocation.error.invalid_request"),
      ],
      [
        { listingAttendeeId: "999999" },
        unitUrl,
        t("stock.allocation.error.booking_missing"),
      ],
    ] as const) {
      await followTo(
        room.app,
        await confirmTransfer(unitConfirm, extra),
        dest,
        msg,
        "error",
      );
    }
    // Editing the held item advances revision while keeping the hold -> item-stale copy.
    expect(
      (
        await room.api.put(`${PATH}/${unit.id}`, {
          name: "Renamed Held Unit",
          revision: heldUnit.revision,
        })
      ).status,
    ).toBe(200);
    await followTo(
      room.app,
      await confirmTransfer(unitConfirm),
      unitTransferPath,
      t("stock.item.error.stale"),
      "error",
    );
    const releasedUnit = await room.itemEvent(
      await room.current(unit),
      "release",
    );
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
    expect(
      (
        await room.api.post(`${PATH}/${unit.id}/transition`, {
          event: "check_out",
          revision: (await room.current(unit)).revision,
        })
      ).status,
    ).toBe(200);
    // Manual check-out keeps manual check-in available and is not treated as an order loan.
    const checkedIn = await room.itemEvent(unit, "check_in");
    expect(checkedIn.status).toBe("available");
  });
});
