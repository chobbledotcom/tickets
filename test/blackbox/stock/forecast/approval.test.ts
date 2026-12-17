import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { CatalogImpactConflictSchema } from "#shared/stock/forecast/catalog-impact.ts";
import {
  ApproveStockPlanConflictSchema,
  ApproveStockPlanResponseSchema,
  type PlanChangeDiff,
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
import { addBulkItem, changeItem } from "#test/blackbox/stock/items.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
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

const fridayNight = () => new FakeTime("2026-12-18T23:59:59Z");
const approvalPage = `${FORECAST_PAGE}?from=${SAT}&to=${SAT}`;

const reviewedOrder = async () => {
  const { room, pool_id } = await setup();
  const light = await room.unit("LAMP", { pool_id });
  const order = await room.book("Alice", SAT);
  const body = await proposal(room, SAT);
  const changed = async (kind: PlanChangeDiff["kind"], detail: RegExp) => {
    const item = await room.current(light);
    const activity = await getAttendeeActivityLog(order.attendeeId);
    const conflict = wireAnswer(
      await room.api.post(approve, body),
      ApproveStockPlanConflictSchema,
      409,
    );
    expect(conflict).toMatchObject({
      code: "plan_changed",
      diffs: [{ detail: expect.stringMatching(detail), kind }],
    });
    expect(await room.list()).toEqual([]);
    expect(await room.current(light)).toEqual(item);
    expect(await getAttendeeActivityLog(order.attendeeId)).toEqual(activity);
  };
  return { body, changed, light, order, pool_id, room };
};

describeWithEnv("blackbox > approval of pooled stock", { db: true }, () => {
  it("keeps the chosen light after an email and a stock note change", async () => {
    using _clock = fridayNight();
    const { body, light, order, room } = await reviewedOrder();
    const edit = await room.api.put(
      `/api/admin/attendees/${order.attendeeId}`,
      {
        email: "new-address@example.test",
        lines: [
          { date: SAT, durationDays: 1, listingId: room.daily.id, quantity: 1 },
        ],
        name: "Alice",
      },
    );
    expect(edit.status).toBe(200);
    const note = await changeItem(room.api, light.id, {
      description: "The manual is in the office.",
      revision: light.revision,
    });
    expect(note.status).toBe(200);
    const saved = wireAnswer(
      await room.api.post(approve, body),
      ApproveStockPlanResponseSchema,
      201,
    );
    expect(saved.allocations).toMatchObject([
      {
        listing_attendee_id: order.listingAttendeeId,
        quantity: 1,
        status: "reserved",
        stock_item_id: light.id,
      },
    ]);
    expect(await room.list()).toEqual(saved.allocations);
  });

  it("accepts the original form after midnight, an unused alternative and a Sunday reservation", async () => {
    using clock = fridayNight();
    const { light, order, pool_id, room } = await reviewedOrder();
    const form = await room.app.get(approvalPage);
    await room.unit("ALTERNATIVE", { pool_id });
    const sunday = await room.reserve(await room.book("Bob", SUN), light);
    clock.tick(2000);
    const result = await room.app.submitPage(form, `${FORECAST_PAGE}/approve`);
    expect(result.status).toBe(302);
    const assignments = await room.list();
    expect(assignments).toHaveLength(2);
    expect(assignments).toContainEqual(sunday);
    expect(assignments).toContainEqual(
      expect.objectContaining({
        listing_attendee_id: order.listingAttendeeId,
        quantity: 1,
        status: "reserved",
        stock_item_id: light.id,
      }),
    );
  });

  it("shows both SKUs on the form and API and never substitutes another light", async () => {
    using _clock = fridayNight();
    const { body, changed, light, room } = await reviewedOrder();
    expect(body.review.items).toMatchObject([{ id: light.id, sku: "LAMP" }]);
    const form = await room.app.get(approvalPage);
    const renamed = await changeItem(room.api, light.id, {
      revision: light.revision,
      sku: "OTHER",
    });
    expect(renamed.status).toBe(200);
    const beforeAfter = /LAMP ×1.*→.*OTHER ×1/;
    await changed("item_changed", beforeAfter);
    const result = await room.app.submitPage(form, `${FORECAST_PAGE}/approve`);
    expect(result.status).toBe(409);
    expect(result.html).toMatch(beforeAfter);
    expect(await room.list()).toEqual([]);
  });

  it("refuses the same SKU when the only light is damaged", async () => {
    using _clock = fridayNight();
    const { changed, light, room } = await reviewedOrder();
    await room.itemEvent(light, "report_damaged");
    await changed("item_changed", /LAMP ×1.*Usable stock →.*Damaged/);
    const refreshed = await readForecast(room.api, `?from=${SAT}&to=${SAT}`);
    expect(refreshed.plan_groups).toMatchObject([
      { result: { day: SAT, kind: "short", missing: 1 }, review: null },
    ]);
  });

  it("reports a new required kit part rather than an invalid pick", async () => {
    using _clock = fridayNight();
    const { changed, light, room } = await reviewedOrder();
    const cables = await room.bulk("LEAD", 4);
    const preview = wireAnswer(
      await room.attachAccessory(light, cables, 2),
      CatalogImpactConflictSchema,
      409,
    );
    const attached = await room.attachAccessory(
      light,
      cables,
      2,
      preview.confirm_impact,
    );
    expect(attached.status).toBe(201);
    await changed("link_changed", /LAMP · LEAD · — → ×2/);
  });

  it("reports the hold on the last light without naming its recipient", async () => {
    using _clock = fridayNight();
    const { changed, light, room } = await reviewedOrder();
    const placed = await room.api.post("/api/admin/stock-holds", {
      held_for: "Private recipient",
      idempotency_key: "held-before-approval",
      last_day: SAT,
      quantity: 1,
      revision: light.revision,
      stock_item_id: light.id,
    });
    expect(placed.status).toBe(201);
    await changed("hold_changed", /^LAMP \(18–19 December 2026\) · — → ×1$/);
  });

  it("identifies the overdue Friday loan when midnight blocks Saturday", async () => {
    using clock = fridayNight();
    const { room, pool_id } = await setup();
    const light = await room.unit("LOAN", { pool_id });
    const friday = await room.book("Bob", "2026-12-18");
    const loan = await room.checkOut(friday, light);
    await room.order("Alice", SAT);
    const body = await proposal(room, SAT);
    clock.tick(2000);
    const result = wireAnswer(
      await room.api.post(approve, body),
      ApproveStockPlanConflictSchema,
      409,
    );
    expect(result).toMatchObject({
      code: "plan_changed",
      diffs: [
        {
          detail: expect.stringMatching(
            /— → Order #\d+, LOAN ×1, Friday 18 December 2026, Overdue for return/,
          ),
          kind: "allocation_changed",
        },
      ],
    });
    expect(await room.list()).toEqual([loan]);
    expect((await room.current(light)).status).toBe("checked_out");
  });

  it("includes a new Monday order connected through Sunday when only Saturday was visible", async () => {
    using _clock = fridayNight();
    const { room, pool_id } = await setup();
    await addBulkItem(room, { pool_id, quantity: 2 });
    await room.order("Alice", SAT, { durationDays: 2 });
    await room.order("Bob", SUN, { durationDays: 2 });
    const body = await proposal(room, SAT);
    expect(body.booking_ids).toHaveLength(2);
    const monday = await room.book("Carol", "2026-12-21");
    const result = wireAnswer(
      await room.api.post(approve, body),
      ApproveStockPlanConflictSchema,
      409,
    );
    expect(result).toMatchObject({
      code: "plan_changed",
      diffs: [
        {
          detail: expect.stringContaining(
            `#${monday.listingAttendeeId} · — → Customer #${monday.attendeeId}`,
          ),
          kind: "booking_changed",
        },
      ],
    });
    expect(await room.list()).toEqual([]);
  });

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
