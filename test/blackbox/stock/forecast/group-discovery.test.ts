import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { range } from "#fp";
import { t } from "#i18n";
import { addDays } from "#shared/dates.ts";
import { firstOf } from "#shared/required-value.ts";
import {
  ApproveStockPlanConflictSchema,
  ApproveStockPlanResponseSchema,
} from "#shared/stock/plan/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import type { Api } from "#test/blackbox/api.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import { addListing } from "#test/blackbox/seed.ts";
import {
  addPool,
  FORECAST_API,
  FORECAST_PAGE,
  hire,
  linkItemListing,
  linkPoolListing,
  readForecast,
  SAT,
  SUN,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const MON = "2026-12-21";
const saturday = `?from=${SAT}&to=${SAT}`;
const clock = () => new FakeTime("2026-12-17T10:00:00Z");

const tentHire = async () => {
  const room = await hire("Tent hire");
  const pool = await addPool(room.api, "Tents");
  const tent = await room.unit("TENT-1", { pool_id: pool.id });
  await room.unit("TENT-2", { pool_id: pool.id });
  await linkPoolListing(room.api, pool.id, room.daily.id);
  return { pool, room, tent };
};

const proposal = async ({ api }: { api: Api }) => {
  const forecast = await readForecast(api, saturday);
  expect(forecast.days.map((day) => day.date)).toEqual([SAT]);
  const [group] = firstOf(forecast.plan_groups, "No Saturday group");
  if (group.result.kind !== "suggested") throw new Error("No suggestion");
  const command = {
    booking_ids: group.booking_ids,
    idempotency_key: "approve-from-saturday",
    picks: group.result.picks,
    review: group.review,
  };
  return { approve: () => api.post(`${FORECAST_API}/approve`, command), group };
};

const overlappingOrders = async () => {
  const { room } = await tentHire();
  const alice = await room.book("Alice", SAT, { durationDays: 2 });
  const bob = await room.book("Bob", SUN, { durationDays: 2 });
  const carol = await room.book("Carol", MON);
  const ids = [alice, bob, carol].map((order) => order.listingAttendeeId);
  const { approve, group } = await proposal(room);
  expect(group.booking_ids).toEqual(ids);
  expect(group.dates).toEqual([SAT, SUN, MON]);
  return { approve, carol, ids, room };
};

describeWithEnv("blackbox > Forecast group discovery", { db: true }, () => {
  it("reserves all three orders from Saturday without exceeding two tents per day", async () => {
    using _time = clock();
    const { approve, ids, room } = await overlappingOrders();
    const monday = await readForecast(room.api, `?from=${MON}&to=${MON}`);
    expect(monday.plan_groups.map((group) => group.booking_ids)).toEqual([ids]);
    wireAnswer(await approve(), ApproveStockPlanResponseSchema, 201);
    const reserved = (await room.list()).toSorted(
      (a, b) => a.listing_attendee_id - b.listing_attendee_id,
    );
    expect(reserved.map((row) => row.listing_attendee_id)).toEqual(ids);
    expect(reserved.map((row) => row.status)).toEqual([
      "reserved",
      "reserved",
      "reserved",
    ]);
    const [first, second, third] = reserved.map((row) => row.stock_item_id);
    expect(first).toBe(third);
    expect(second).not.toBe(first);
    const after = await readForecast(room.api, `?from=${SAT}&to=${MON}`);
    expect(after.plan_groups).toEqual([]);
    expect(
      after.days.map((day) => day.resources.map((row) => row.allocated)),
    ).toEqual([[1], [2], [2]]);
  });

  it("refuses the Saturday suggestion after the Monday order changes", async () => {
    using _time = clock();
    const { approve, carol, room } = await overlappingOrders();
    const edit = await room.api.put(
      `/api/admin/attendees/${carol.attendeeId}`,
      {
        email: "carol@example.test",
        lines: [
          { date: MON, durationDays: 1, listingId: room.daily.id, quantity: 2 },
        ],
        name: "Carol",
      },
    );
    expect(edit.status).toBe(200);
    const conflict = wireAnswer(
      await approve(),
      ApproveStockPlanConflictSchema,
      409,
    );
    expect(conflict).toMatchObject({
      code: "plan_changed",
      diffs: expect.arrayContaining([
        expect.objectContaining({ kind: "booking_changed" }),
      ]),
    });
    expect(await room.list()).toEqual([]);
  });

  it("limits only the open chain, even with a distant reservation on the same pool", async () => {
    using _time = clock();
    const { room, tent } = await tentHire();
    const distant = await room.book("Remote", "2027-03-01", { quantity: 2 });
    const hold = await room.reserve(distant, tent);
    const first = await room.book("Alice", SAT, { durationDays: 2 });
    const { approve } = await proposal(room);
    const start = parseDateStringOrThrow(SAT, "Saturday");
    for (const i of range(1, 9)) {
      await room.order(`Guest ${i}`, addDays(start, i), { durationDays: 2 });
    }
    // Sunday already sees two hires and can close the chain in eight reads.
    const sunday = await readForecast(room.api, `?from=${SUN}&to=${SUN}`);
    const [chain] = firstOf(sunday.plan_groups, "No Sunday plan");
    expect(chain.booking_ids).toHaveLength(9);
    expect(chain.booking_ids[0]).toBe(first.listingAttendeeId);
    expect(chain.result.kind).toBe("suggested");
    const show = await addListing(room.api, {
      date: `${SAT}T12:00:00Z`,
      max_attendees: 5,
      name: "Concert",
    });
    const mic = await room.unit("MIC");
    await linkItemListing(room.api, mic.id, show.id);
    const separate = await room.book("Singer", show);
    const forecast = await readForecast(room.api, saturday);
    expect(forecast.plan_groups).toMatchObject([
      {
        booking_ids: chain.booking_ids,
        result: { kind: "not_verified" },
        review: null,
      },
      {
        booking_ids: [separate.listingAttendeeId],
        result: { kind: "suggested" },
      },
    ]);
    const rows = await listRows(room.app, FORECAST_PAGE + saturday);
    expect(rows.find(([name]) => name === "Tents")?.at(-1)).toBe(
      t("stock.forecast.manual_check"),
    );
    expect(rows.find(([name]) => name?.includes("MIC"))?.at(-1)).toBe(
      t("stock.forecast.enough"),
    );
    const conflict = wireAnswer(
      await approve(),
      ApproveStockPlanConflictSchema,
      409,
    );
    expect(conflict.code).toBe("invalid_plan");
    expect(await room.list()).toEqual([hold]);
  });
});
