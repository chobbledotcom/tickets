import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { t } from "#i18n";
import { stockAllocationApi } from "#shared/admin-api-stock-allocations.ts";
import { followTo, formToken } from "#test/blackbox/settings.ts";
import {
  ALLOC_PATH,
  ALLOC_TRANSITION_HTML,
  allocationConflict,
  hire,
  SAT,
  SUN,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import {
  confirmLoss,
  previewLoss,
} from "#test/blackbox/stock/allocations/loss.ts";
import { placeHold, releaseHold } from "#test/blackbox/stock/holds.ts";
import { historyOf } from "#test/blackbox/stock/items.ts";
import { raced, refusalOf } from "#test/blackbox/stock/locations.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withStockMovementFault } from "#test-utils/db-fault.ts";

describeWithEnv("blackbox > stock allocations API", { db: true }, () => {
  it("allows adjacent reservations but only one physical checkout", async () => {
    const room = await hire("Bell Tent Hire");
    const tent = await room.unit("TENT-01");
    const alice = await room.book("Alice Sat", SAT);
    const dave = await room.book("Dave Sun", SUN);
    const carol = await room.book("Carol Weekend", SAT, { durationDays: 2 });
    const saturday = await room.reserve(alice, tent);
    const sunday = await room.reserve(dave, tent);
    const status = async () => (await room.current(tent)).status;
    expect(await status()).toBe("reserved");

    expect(
      allocationConflict(
        await room.request(carol, tent, { status: "reserved" }),
      ),
    ).toMatchObject({
      code: "date_conflict",
      conflict_day: SAT,
    });
    const { allocation } = await room.move(saturday, "check_out");
    expect(allocation.status).toBe("checked_out");
    expect(await status()).toBe("checked_out");
    expect(refusalOf(await room.transition(sunday, "check_out"))).toEqual([
      409,
      t("stock.allocation.error.item_checked_out"),
    ]);
    await room.move(allocation, "return");
    expect(await status()).toBe("reserved");
    expect(await historyOf(room.app, tent.id)).toEqual([
      ["Status changed", "Available", "Reserved"],
      ["Status changed", "Checked out", "Available"],
      ["Status changed", "Reserved", "Checked out"],
      ["Status changed", "Available", "Reserved"],
      ["Added", "—", "B1"],
    ]);
    const sundayOut = await room.move(sunday, "check_out");
    expect(await status()).toBe("checked_out");
    await room.move(sundayOut.allocation, "return");
    expect(await status()).toBe("available");
  });

  it("refuses an early checkout through a hold but keeps the later order", async () => {
    using _clock = new FakeTime("2026-12-19T10:00:00Z");
    const room = await hire("Held cables");
    const cables = await room.bulk("CABLE-2", 2);
    const order = await room.reserve(
      await room.book("Tomorrow", SUN),
      cables,
      2,
    );
    const hold = await placeHold(room.api, cables, "Crew", SAT, 1);
    expect(
      allocationConflict(await room.transition(order, "check_out")),
    ).toMatchObject({
      available: 1,
      code: "insufficient_quantity",
      conflict_day: SAT,
      requested: 2,
    });
    expect(await room.list()).toEqual([order]);
    expect((await releaseHold(room.api, hold)).status).toBe(200);
    const out = await room.move(order, "check_out");
    await room.move(out.allocation, "return");
    expect(await room.current(cables)).toEqual(cables);
    expect(await historyOf(room.app, cables.id)).toEqual([
      ["Added", "—", "B1"],
    ]);
  });

  it("warns about future reservations when a checked-out unit is lost", async () => {
    const room = await hire("Generator Hire");
    const gen = await room.unit("GEN-01");
    const alice = await room.book("Alice", SAT);
    const dave = await room.book("Dave", SUN);
    const direct = await room.checkOut(alice, gen);
    expect(direct.status).toBe("checked_out");
    expect((await room.current(gen)).status).toBe("checked_out");
    expect(
      wireAnswer(
        await room.transition(direct, "cancel"),
        stockAllocationApi.custom.transition.conflictSchema,
        409,
      ).code,
    ).toBe("refused");
    const future = await room.reserve(dave, gen);
    expect(
      allocationConflict(
        await room.api.get(`${ALLOC_PATH}/${future.id}/loss-preview`),
      ).code,
    ).toBe("refused");
    // Direct HTML transition endpoint rejects mark_lost (must use preview flow).
    const csrf = await formToken(room.app);
    for (const fields of [
      {
        allocationId: String(direct.id),
        event: "mark_lost",
        revision: String(direct.revision),
      },
      {
        event: "mark_lost",
        target: `${direct.id}:${direct.revision}`,
      },
    ]) {
      const blocked = await room.app.postRaw(ALLOC_TRANSITION_HTML, {
        csrfToken: csrf,
        returnTo: alice.path,
        ...fields,
      });
      await followTo(
        room.app,
        blocked,
        alice.path,
        t("stock.allocation.error.invalid_request"),
        "error",
      );
    }
    expect((await room.current(gen)).status).toBe("checked_out");

    const preview = await previewLoss(room.api, direct);
    expect(preview.affected_orders).toEqual([
      {
        id: future.id,
        quantity: 1,
        status: "reserved",
        window: { end_day: "2026-12-21", start_day: SUN },
      },
    ]);
    const lost = await confirmLoss(room.api, preview);
    expect(lost.allocation.status).toBe("lost");
    expect(lost.warnings).toEqual([
      { affected_count: 1, kind: "unit_future_reservations", sku: "GEN-01" },
    ]);
    expect((await room.current(gen)).status).toBe("missing");
    const cancelled = await room.move(future, "cancel");
    expect(cancelled.allocation.status).toBe("cancelled");
    expect((await room.current(gen)).status).toBe("missing");
  });

  it("limits bulk reservations by day and warns when a loss causes a shortage", async () => {
    const room = await hire("Cable Pack");
    const cables = await room.bulk("CBL-5", 5);
    const sat = await room.book("Sat Crew", SAT);
    const sun = await room.book("Sun Crew", SUN);
    const out = await room.checkOut(sat, cables, 3);
    expect(
      allocationConflict(
        await room.request(sat, cables, {
          quantity: 3,
          status: "reserved",
        }),
      ),
    ).toMatchObject({
      available: 2,
      code: "insufficient_quantity",
      requested: 3,
    });
    await room.reserve(sun, cables, 4);
    const lost = await confirmLoss(room.api, await previewLoss(room.api, out));
    expect(lost.allocation.status).toBe("lost");
    expect(lost.warnings).toEqual([
      { affected_count: 2, kind: "bulk_future_shortage", sku: "CBL-5" },
    ]);
    expect((await room.current(cables)).quantity).toBe(2);
  });

  it("assigns a kit only when every required accessory is free", async () => {
    const room = await hire("PA Package");
    const pa = await room.unit("PA-01");
    const mic = await room.unit("MIC-01", {
      item_kind: "accessory",
      name: "Mic",
    });
    const cables = await room.bulk("CBL-KIT", 4);
    await room.requireAccessory(pa, mic);
    await room.requireAccessory(pa, cables, 2);
    const band = await room.book("Band 1", SAT);
    const hold = await room.reserve(await room.book("Band 2", SAT), mic);
    expect(await room.blockedKit(band, pa)).toMatchObject([
      { reason: "date_conflict", sku: "MIC-01" },
    ]);
    expect(await room.list()).toEqual([hold]);

    await room.move(hold, "cancel");
    const options = { idempotency_key: "kit-key-1", include_kit: true };
    const kit = await room.create(band, pa, options);
    expect(kit.allocation.stock_item_id).toBe(pa.id);
    expect(
      kit.accessory_allocations
        .toSorted((a, b) => a.stock_item_id - b.stock_item_id)
        .map((row) => [row.stock_item_id, row.quantity]),
    ).toEqual([
      [mic.id, 1],
      [cables.id, 2],
    ]);
    await room.requireAccessory(pa, await room.unit("STAND-01"));
    await room.create(band, cables, { idempotency_key: "other-key-1" });
    expect(await room.create(band, pa, options, true)).toEqual({
      ...kit,
      replayed: true,
    });
    expect(
      allocationConflict(
        await room.request(band, pa, {
          idempotency_key: options.idempotency_key,
        }),
      ).code,
    ).toBe("idempotency_conflict");
    const rows = await room.list(
      `?listing_attendee_id=${band.listingAttendeeId}`,
    );
    expect(rows).toHaveLength(4);
    const next = await room.book("Band 3", SUN);
    const racedKit = { idempotency_key: "kit-race-1", include_kit: true };
    const [firstRace, secondRace] = await Promise.all([
      room.request(next, pa, racedKit),
      room.request(next, pa, racedKit),
    ]);
    expect([firstRace.status, secondRace.status].toSorted()).toEqual([
      200, 201,
    ]);
    const winner = firstRace.status === 201 ? firstRace.body : secondRace.body;
    const replay = firstRace.status === 200 ? firstRace.body : secondRace.body;
    expect(replay).toEqual({ ...(winner as object), replayed: true });
    expect(
      (winner as { accessory_allocations: unknown[] }).accessory_allocations,
    ).toHaveLength(3);
    const later = await room.book("Band 4", "2026-06-15");
    const unkeyedKit = await room.create(later, pa, { include_kit: true });
    expect(unkeyedKit.accessory_allocations).toHaveLength(3);
  });

  it("distinguishes a kit request even when the kit is empty", async () => {
    const room = await hire("Stand Hire");
    const stand = await room.unit("STAND-02");
    const a = await room.book("Stand A", SAT);
    const b = await room.book("Stand B", SUN);
    const options = { idempotency_key: "stand-key", include_kit: true };
    const empty = await room.create(a, stand, options);
    expect(empty.accessory_allocations).toEqual([]);
    const clamp = await room.unit("CLAMP-01");
    await room.requireAccessory(stand, clamp);
    expect(await room.create(a, stand, options, true)).toEqual({
      ...empty,
      replayed: true,
    });
    const plain = { idempotency_key: "stand-key-2" };
    await room.create(b, stand, plain);
    expect(
      allocationConflict(
        await room.request(b, stand, {
          ...plain,
          include_kit: true,
        }),
      ).code,
    ).toBe("idempotency_conflict");
    expect(await room.list(`?stock_item_id=${clamp.id}`)).toEqual([]);
  });

  it("replays only the same request and keeps the key out of every response", async () => {
    const room = await hire("Rig Hire");
    const rig = await room.unit("RIG-01");
    const a = await room.book("Order A", SAT);
    const b = await room.book("Order B", SAT);
    const options = {
      idempotency_key: "alloc-key-1",
      status: "reserved",
    } as const;
    const first = await room.create(a, rig, options);
    const { allocation } = first;
    expect(allocation).not.toHaveProperty("idempotency_key");
    expect(await room.create(a, rig, options, true)).toEqual({
      ...first,
      replayed: true,
    });
    expect((await room.request(b, rig, options)).status).toBe(409);
    expect(
      allocationConflict(
        await room.request(a, rig, {
          ...options,
          status: "checked_out",
        }),
      ).code,
    ).toBe("idempotency_conflict");
    expect(
      await room.list(`?attendee_id=${a.attendeeId}&status=reserved`),
    ).toEqual([allocation]);
    expect(
      await room.list(`?listing_attendee_id=${b.listingAttendeeId}`),
    ).toEqual([]);
    expect(await room.api.get(`${ALLOC_PATH}/${allocation.id}`)).toEqual({
      body: { allocation },
      status: 200,
    });
    for (const query of ["status=bogus", "attendee_id=0"]) {
      expect((await room.api.get(`${ALLOC_PATH}?${query}`)).status).toBe(400);
    }
    const stale = { id: allocation.id, revision: allocation.revision + 5 };
    expect((await room.transition(stale, "check_out")).status).toBe(409);
    const checked = await room.move(allocation, "check_out");
    expect(checked.allocation.status).toBe("checked_out");
    expect(await room.create(a, rig, options, true)).toEqual({
      accessory_allocations: [],
      allocation: checked.allocation,
      replayed: true,
    });

    const fresh = await room.unit("RIG-02");
    const results = await raced([
      room.request(a, fresh),
      room.request(b, fresh),
    ]);
    expect(results.map(([status]) => status)).toEqual([201, 409]);
    expect(await room.list(`?stock_item_id=${fresh.id}`)).toHaveLength(1);

    const intact = await room.unit("RIG-03");
    await expect(
      withStockMovementFault("status_change")(() => room.request(a, intact)),
    ).rejects.toThrow("stock movement write refused");
    expect(await room.list(`?stock_item_id=${intact.id}`)).toEqual([]);
    expect((await room.current(intact)).status).toBe("available");
  });
});
