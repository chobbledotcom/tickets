import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { sql, sqlLiteral } from "#db/sql.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { addListing } from "#test/blackbox/seed.ts";
import {
  addPool,
  FORECAST_API,
  hire,
  linkPoolListing,
  readForecast,
  SAT,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { listedItems } from "#test/blackbox/stock/items.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import { tableRowCount } from "#test-utils/db/migration-test-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";

const setup = async () => {
  const room = await hire("Stage sound");
  const pool = await addPool(room.api, "Speakers");
  const speaker = await room.unit("SPEAKER", {
    name: "Stage speaker",
    pool_id: pool.id,
  });
  const mixer = await room.unit("MIXER", { name: "Mix desk" });
  const cable = await room.unit("POWER", {
    item_kind: "accessory",
    name: "Power cable",
  });
  await room.requireAccessory(speaker, cable);
  await room.requireAccessory(mixer, cable);
  await linkPoolListing(room.api, pool.id, room.daily.id);
  const show = await addListing(room.api, {
    date: `${SAT}T18:00:00.000Z`,
    max_attendees: 5,
    name: "Mix desk hire",
  });
  const alice = await room.book("Alice", SAT);
  const bob = await room.book("Bob", show);
  const forecast = await readForecast(room.api, `?from=${SAT}&to=${SAT}`);
  const [group] = firstOf(forecast.plan_groups, "Expected a speaker plan");
  const picks = [speaker, cable].map(({ id }) => ({
    listing_attendee_id: alice.listingAttendeeId,
    quantity: 1,
    stock_item_id: id,
  }));
  expect(group.result).toEqual({ kind: "suggested", picks });
  const approve = () =>
    room.api.post(`${FORECAST_API}/approve`, {
      booking_ids: group.booking_ids,
      idempotency_key: "approve-stage-sound",
      picks,
      review: group.review,
    });
  const assign = () =>
    room.request(bob, mixer, {
      idempotency_key: "assign-mixer",
      include_kit: true,
      status: "reserved",
    });
  return { alice, approve, assign, bob, cable, mixer, room, speaker };
};

const creationMessages = async (attendeeId: number) =>
  (await getAttendeeActivityLog(attendeeId))
    .map((entry) => entry.message)
    .filter((message) =>
      /^(Stock allocation|Approved warehouse plan)/.test(message),
    );

describeWithEnv("blackbox > stock creation transactions", { db: true }, () => {
  it("gives the last cable to either the direct kit or the approved plan, never both", async () => {
    using _time = new FakeTime("2026-12-17T10:00:00Z");
    const { alice, approve, assign, bob, cable, mixer, room, speaker } =
      await setup();
    const [direct, plan] = await Promise.all([assign(), approve()]);
    expect([direct.status, plan.status].toSorted()).toEqual([201, 409]);
    const attempts = [
      {
        conflict: {
          blockers: [{ item_id: cable.id, reason: "date_conflict" }],
          code: "kit_blocked",
        },
        customer: bob,
        item: mixer,
        message:
          "Stock allocation 'MIXER' (reserved, qty 1) on 'Mix desk hire'",
        response: direct,
      },
      {
        conflict: { code: "plan_changed" },
        customer: alice,
        item: speaker,
        message: "Approved warehouse plan (2 assignments) on 'Stage sound'",
        response: plan,
      },
    ];
    const outcome = (status: number) =>
      requireValue(
        attempts.find(({ response }) => response.status === status),
        `Expected one request with status ${status}`,
      );
    const winner = outcome(201);
    const loser = outcome(409);
    expect(loser.response.body).toMatchObject(loser.conflict);
    expect(await room.current(loser.item)).toEqual(loser.item);
    expect(await creationMessages(loser.customer.attendeeId)).toEqual([]);
    expect(await creationMessages(winner.customer.attendeeId)).toEqual([
      winner.message,
    ]);
    const rows = await room.list();
    expect(rows).toHaveLength(2);
    const byItem = rows.toSorted((a, b) => a.stock_item_id - b.stock_item_id);
    expect(byItem).toMatchObject(
      [winner.item, cable].map(({ id }) => ({
        listing_attendee_id: winner.customer.listingAttendeeId,
        quantity: 1,
        status: "reserved",
        stock_item_id: id,
      })),
    );
    for (const item of [winner.item, cable]) {
      expect(await room.current(item)).toEqual({
        ...item,
        revision: item.revision + 1,
        status: "reserved",
      });
    }
  });

  for (const command of ["assign", "approve"] as const) {
    it(`rolls back the whole kit if the cable movement fails on ${command}`, async () => {
      using _time = new FakeTime("2026-12-17T10:00:00Z");
      const fixture = await setup();
      const { alice, bob, cable, room } = fixture;
      const state = async () => ({
        activity: [
          await creationMessages(alice.attendeeId),
          await creationMessages(bob.attendeeId),
        ],
        items: await listedItems(room.api),
        movements: await tableRowCount("stock_movements"),
      });
      const before = await state();
      const fault = withDbFault(
        sql`CREATE TRIGGER fail_cable_movement AFTER INSERT ON stock_movements
          WHEN NEW.stock_item_id = ${sqlLiteral(cable.id)}
          BEGIN SELECT RAISE(ABORT, 'Cable movement refused'); END`,
        "fail_cable_movement",
        fixture[command],
      );
      await expect(fault).rejects.toThrow("Cable movement refused");
      expect(await room.list()).toEqual([]);
      expect(await state()).toEqual(before);
      expect((await fixture[command]()).status).toBe(201);
    });
  }
});
