import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  ApproveStockPlanConflictSchema,
  ApproveStockPlanResponseSchema,
} from "#shared/stock/plan/result.ts";
import {
  addPool,
  FORECAST_API,
  FORECAST_PAGE,
  hire,
  linkPoolListing,
  readForecast,
  SAT,
  SUN,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { addBulkItem } from "#test/blackbox/stock/items.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

const approve = `${FORECAST_API}/approve`;
const setup = async () => {
  const room = await hire("Stage lights");
  const pool = await addPool(room.api, "Lights");
  await linkPoolListing(room.api, pool.id, room.daily.id);
  return { pool_id: pool.id, room };
};

const proposal = async (
  room: Awaited<ReturnType<typeof hire>>,
  day: string,
) => {
  const forecast = await readForecast(room.api, `?from=${day}&to=${day}`);
  const [group] = forecast.plan_groups;
  if (group?.result.kind !== "suggested" || !group.review) {
    throw new Error("Expected a complete suggestion");
  }
  return {
    booking_ids: group.booking_ids,
    idempotency_key: `lights-for-${day}`,
    picks: group.result.picks,
    review: group.review,
  };
};

describeWithEnv("blackbox > approval of pooled stock", { db: true }, () => {
  it("keeps an empty batch in the review and only reserves available units", async () => {
    using _clock = new FakeTime("2026-12-17T10:00:00Z");
    const { room, pool_id } = await setup();
    const empty = await addBulkItem(room, { pool_id, quantity: 0 });
    const light = await room.unit("LIGHT", { pool_id });
    const line = await room.book("Alice", SAT);
    const body = await proposal(room, SAT);
    expect(body.review.items.find((row) => row.id === empty.id)?.quantity).toBe(
      0,
    );
    expect(body.picks).toEqual([
      {
        listing_attendee_id: line.listingAttendeeId,
        quantity: 1,
        stock_item_id: light.id,
      },
    ]);
    const page = await room.app.get(`${FORECAST_PAGE}?from=${SAT}&to=${SAT}`);
    expect(page.html).toContain("/admin/stock/forecast/approve");
    const saved = wireAnswer(
      await room.api.post(approve, body),
      ApproveStockPlanResponseSchema,
      201,
    );
    expect(saved.allocations.map((row) => row.stock_item_id)).toEqual([
      light.id,
    ]);
  });

  it("rejects two eligible units for one slot without consuming the approval key", async () => {
    using _clock = new FakeTime("2026-12-17T10:00:00Z");
    const { room, pool_id } = await setup();
    const a = await room.unit("A", { pool_id });
    const b = await room.unit("B", { pool_id });
    const line = await room.book("Alice", SAT);
    const body = await proposal(room, SAT);
    const picks = [a, b].map((item) => ({
      listing_attendee_id: line.listingAttendeeId,
      quantity: 1,
      stock_item_id: item.id,
    }));
    const blocked = await room.api.post(approve, { ...body, picks });
    expect(wireAnswer(blocked, ApproveStockPlanConflictSchema, 409).code).toBe(
      "invalid_plan",
    );
    expect(
      (await room.api.post(approve, { ...body, extra_field: true })).status,
    ).toBe(400);
    expect(await room.list()).toEqual([]);
    expect((await room.api.post(approve, body)).status).toBe(201);
    expect(await room.list()).toHaveLength(1);
  });

  it("uses the same number of round trips for one and twenty approvals in one group", async () => {
    using _clock = new FakeTime("2026-12-17T10:00:00Z");
    const { room, pool_id } = await setup();
    await addBulkItem(room, { pool_id, quantity: 20 });
    await room.order("Alice", SAT);
    for (const n of Array.from({ length: 20 }, (_, index) => index)) {
      await room.order(`Guest ${n}`, SUN);
    }
    const measure = async (day: string, count: number) => {
      const body = await proposal(room, day);
      const { result, calls } = await measureWarmRequest(
        () => readForecast(room.api, `?from=${day}&to=${day}`),
        () => room.api.post(approve, body),
      );
      expect(
        wireAnswer(result, ApproveStockPlanResponseSchema, 201).allocations,
      ).toHaveLength(count);
      return calls;
    };
    const one = await measure(SAT, 1);
    expect(await measure(SUN, 20)).toBe(one);
  });

  it("discovers competitors from the reviewed seed even when booking_ids arrive reordered after a split", async () => {
    using _clock = new FakeTime("2026-12-17T10:00:00Z");
    const { room, pool_id } = await setup();
    await room.unit("L-1", { pool_id });
    await room.unit("L-2", { pool_id });
    const first = await room.book("First", SAT);
    const second = await room.book("Second", SAT);
    const body = await proposal(room, SAT);
    // Move second away to another date and add a new competitor on SAT.
    const editSecond = await room.app.get(`${second.path}/edit`);
    expect(
      (
        await room.app.submitPage(editSecond, second.path, {
          startDate: "2026-12-23",
        })
      ).status,
    ).toBe(302);
    const newcomer = await room.book("Newcomer", SAT);
    // Send booking_ids reversed (second first) while review.bookings keeps first at [0].
    const conflict = wireAnswer(
      await room.api.post(approve, {
        ...body,
        booking_ids: [second.listingAttendeeId, first.listingAttendeeId],
      }),
      ApproveStockPlanConflictSchema,
      409,
    );
    expect(conflict.code).toBe("plan_changed");
    if (conflict.code === "plan_changed") {
      expect(
        conflict.diffs.some(
          (d) =>
            d.kind === "booking_changed" &&
            d.detail.startsWith(`#${newcomer.listingAttendeeId} `),
        ),
      ).toBe(true);
    }
  });
});
