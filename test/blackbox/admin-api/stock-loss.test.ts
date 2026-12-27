import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { stockHoldApi } from "#shared/admin-api-stock.ts";
import {
  commitLoss,
  expectLossConflict,
  handoverPath,
  markLostPath,
  previewLoss,
  reserveClaim,
} from "#test/blackbox/admin-api/stock-loss.ts";
import { list } from "#test/blackbox/admin-api/stock-reservations.ts";
import { expectJson } from "#test/blackbox/api.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import { addBooking, createdId } from "#test/blackbox/seed.ts";
import { formToken, toggleFeature } from "#test/blackbox/settings.ts";
import {
  HOLD_API,
  holdBody,
  placeHold,
  releaseHold,
} from "#test/blackbox/stock/holds.ts";
import {
  addBulkItem,
  addItem,
  historyOf,
  itemBody,
  listedItems,
  PATH,
  savedItem,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { unitBooking } from "#test/blackbox/stock/reservations.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const attendeeApi = "/api/admin/attendees";

describeWithEnv("Warehouse loss API", { db: true, triggers: true }, () => {
  it("commits a unit loss with revision, history, activity log, and future warning", async () => {
    using _clock = new FakeTime("2026-12-16T10:00:00.000Z");
    const room = await stockRoom();
    const { api, app } = room;
    const daily = await addDailyRig(api, "Mic Hire");
    const unit = await addItem(api, itemBody(room, { sku: "MIC-01" }));
    const first = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-16",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "First",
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
      name: "Second",
    });
    const { owner, row: out } = await reserveClaim(
      api,
      first,
      unit.id,
      1,
      true,
    );
    await reserveClaim(api, second, unit.id, 1, false);
    const beforeHistory = await historyOf(app, unit.id);
    const beforeItem = savedItem(await api.get(`${PATH}/${unit.id}`));
    const beforeLog = await activityLogEntries(app);
    const preview = await previewLoss(api, owner, out.id);

    const committed = await commitLoss(api, owner, out, preview.preview_token);
    expect(committed).toEqual({
      reservations: [{ ...out, revision: out.revision + 1, status: "lost" }],
      warnings: [
        {
          affected_count: 1,
          kind: "unit_future_reservations",
          sku: unit.sku,
        },
      ],
    });
    const afterItem = savedItem(await api.get(`${PATH}/${unit.id}`));
    expect(afterItem.status).toBe("missing");
    expect(afterItem.revision).toBe(beforeItem.revision + 1);
    expect(await historyOf(app, unit.id)).toEqual([
      ["Status changed", "Checked out", "Missing"],
      ...beforeHistory,
    ]);
    const newEntries = (await activityLogEntries(app)).slice(
      0,
      Math.max(0, (await activityLogEntries(app)).length - beforeLog.length),
    );
    expect(newEntries.join(" ")).toContain("marked lost");
  });

  it("binds a batch loss preview to holds, keeps parity with stockPeak, and warns on commit", async () => {
    using clock = new FakeTime("2026-12-14T10:00:00.000Z");
    const room = await stockRoom();
    const { api, app, listing } = room;
    const daily = await addDailyRig(api, "Cable Hire");
    const cables = await addBulkItem(room, { quantity: 5, sku: "CABLES" });

    const pastCustomer = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-14",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Earlier",
    });
    const { row: past } = await reserveClaim(api, pastCustomer, cables.id, 2);

    clock.tick(2 * 86_400_000);
    const currentCustomer = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-16",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Current",
    });
    const nextCustomer = await createdId(api, attendeeApi, "attendee", {
      lines: [
        {
          date: "2026-12-19",
          durationDays: 2,
          listingId: daily.id,
          quantity: 1,
        },
      ],
      name: "Later",
    });
    const openCustomer = await addBooking(api, listing, { name: "No date" });

    const { owner, row: out } = await reserveClaim(
      api,
      currentCustomer,
      cables.id,
      3,
      true,
    );
    const { row: next } = await reserveClaim(api, nextCustomer, cables.id, 2);
    const { row: open } = await reserveClaim(api, openCustomer, cables.id, 1);

    const withoutHold = await previewLoss(api, owner, out.id);
    const recipient = "Private lease";
    const currentCables = async () =>
      savedItem(await api.get(`${PATH}/${cables.id}`));
    const held = await placeHold(
      api,
      await currentCables(),
      recipient,
      "2026-12-20",
      1,
    );
    const beforeLog = await activityLogEntries(app);
    expectLossConflict(
      await api.post(markLostPath, {
        ...owner,
        preview_token: withoutHold.preview_token,
        reservation_id: out.id,
        revision: out.revision,
      }),
      "loss_preview_changed",
      [out],
    );
    expect((await listedItems(api))[0]?.quantity).toBe(5);
    expect(await activityLogEntries(app)).toEqual(beforeLog);

    const preview = await previewLoss(api, owner, out.id);
    expect(JSON.stringify(preview)).not.toContain(recipient);
    expect(preview).toEqual({
      affected_holds: [
        {
          first_day: "2026-12-16",
          id: held.id,
          last_day: "2026-12-20",
          quantity: 1,
          revision: held.revision,
        },
      ],
      affected_orders: [
        {
          first_day: "2026-12-19",
          id: next.id,
          last_day: "2026-12-20",
          quantity: 2,
          status: "reserved",
        },
      ],
      affected_ranges: [
        {
          after_shortage: 2,
          before_shortage: 0,
          demand: 4,
          first_day: "2026-12-19",
          last_day: "2026-12-20",
        },
      ],
      after_supply: 2,
      before_supply: 5,
      lost_quantity: 3,
      past_orders: [
        {
          first_day: "2026-12-14",
          id: past.id,
          last_day: "2026-12-15",
          quantity: 2,
          status: "reserved",
        },
      ],
      preview_token: preview.preview_token,
      reservation_id: out.id,
      revision: out.revision,
      sku: cables.sku,
      stock_item_id: cables.id,
      undated_orders: [
        {
          first_day: null,
          id: open.id,
          last_day: null,
          quantity: 1,
          status: "reserved",
        },
      ],
    });

    const holdBefore = expectJson(
      await api.post(
        HOLD_API,
        holdBody(await currentCables(), "Parity", "2026-12-20", 5),
      ),
      409,
      stockHoldApi.createConflictSchema,
    );
    expect(holdBefore).toMatchObject({
      available: 0,
      code: "hold_unavailable",
      conflict_day: "2026-12-16",
    });

    expect((await releaseHold(api, held)).status).toBe(200);
    const replacement = await placeHold(
      api,
      await currentCables(),
      "Different order",
      "2026-12-20",
      1,
    );
    expectLossConflict(
      await api.post(markLostPath, {
        ...owner,
        preview_token: preview.preview_token,
        reservation_id: out.id,
        revision: out.revision,
      }),
      "loss_preview_changed",
      [out],
    );

    const fresh = await previewLoss(api, owner, out.id);
    expect(fresh.affected_holds.map((hold) => hold.id)).toEqual([
      replacement.id,
    ]);
    const itemBeforeCommit = await currentCables();
    const committed = await commitLoss(api, owner, out, fresh.preview_token);
    expect(committed).toEqual({
      reservations: [{ ...out, revision: out.revision + 1, status: "lost" }],
      warnings: [
        { affected_count: 2, kind: "bulk_future_shortage", sku: cables.sku },
      ],
    });
    const itemAfterCommit = await currentCables();
    expect(itemAfterCommit.quantity).toBe(2);
    expect(itemAfterCommit.revision).toBe(itemBeforeCommit.revision + 1);
    const holdAfter = expectJson(
      await api.post(
        HOLD_API,
        holdBody(itemAfterCommit, "Parity", "2026-12-20", 1),
      ),
      409,
      stockHoldApi.createConflictSchema,
    );
    const range = fresh.affected_ranges[0]!;
    expect(holdAfter).toMatchObject({
      available: Math.max(0, fresh.after_supply - range.demand),
      code: "hold_unavailable",
      conflict_day: range.first_day,
    });
    expectLossConflict(
      await api.post(markLostPath, {
        ...owner,
        preview_token: fresh.preview_token,
        reservation_id: out.id,
        revision: out.revision,
      }),
      "refused",
      committed.reservations,
    );
  });

  it("allows disabling Warehouse once the lost unit is cleared", async () => {
    const unitRoom = await unitBooking();
    const uOut = await reserveClaim(
      unitRoom.api,
      unitRoom.id,
      unitRoom.unit.id,
      1,
      true,
    );
    const uPreview = await previewLoss(unitRoom.api, uOut.owner, uOut.row.id);
    expect(
      (
        await unitRoom.api.post(markLostPath, {
          ...uOut.owner,
          preview_token: uPreview.preview_token,
          reservation_id: uOut.row.id,
          revision: uOut.row.revision,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await toggleFeature(
          unitRoom.app,
          await formToken(unitRoom.app),
          "warehouse",
          false,
        )
      ).status,
    ).toBe(302);
  });

  it("lets exactly one write win when mark_lost and return race", async () => {
    const room = await stockRoom();
    const { api, app, bin, listing } = room;
    const batch = await addBulkItem(room, { quantity: 5, sku: "RACE" });
    const id = await addBooking(api, listing, { name: "Racer" });
    const { owner, row: out } = await reserveClaim(api, id, batch.id, 2, true);
    const preview = await previewLoss(api, owner, out.id);
    const beforeHistory = await historyOf(app, batch.id);
    const [loss, returned] = await Promise.all([
      api.post(markLostPath, {
        ...owner,
        preview_token: preview.preview_token,
        reservation_id: out.id,
        revision: out.revision,
      }),
      api.post(handoverPath, {
        ...owner,
        action: "return",
        targets: [
          {
            destination: [bin.id, bin.path],
            item_revision: batch.revision + 1,
            reservation_id: out.id,
            revision: out.revision,
          },
        ],
      }),
    ]);
    expect([loss.status, returned.status].toSorted()).toEqual([200, 409]);
    const winner = loss.status === 200 ? "lost" : "returned";
    const afterBatch = (await listedItems(api))[0]!;
    expect(afterBatch.quantity).toBe(winner === "lost" ? 3 : 5);
    expect(afterBatch.revision).toBe(
      batch.revision + (winner === "lost" ? 2 : 1),
    );
    expect((await list(api, id)).reservations).toEqual([
      { ...out, revision: out.revision + 1, status: winner },
    ]);
    expect(await historyOf(app, batch.id)).toEqual(beforeHistory);
  });
});
