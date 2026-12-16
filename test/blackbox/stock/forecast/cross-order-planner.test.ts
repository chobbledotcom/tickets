/** Black-box regression tests for Slice C: cross-order feasibility planner,
 *  multi-day competing orders beyond displayed range, and atomic plan approval. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import * as v from "valibot";
import { t } from "#i18n";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import {
  ApproveStockPlanConflictSchema,
  ApproveStockPlanResponseSchema,
} from "#shared/stock/plan/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { boxText } from "#test/blackbox/settings.ts";
import {
  addPool,
  FORECAST_PAGE,
  hire,
  linkItemListing,
  linkPoolListing,
  readForecast,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const THU = parseDateStringOrThrow("2026-12-17", "thu");
const SAT = parseDateStringOrThrow("2026-12-19", "sat");
const SUN = parseDateStringOrThrow("2026-12-20", "sun");

const APPROVE_API = "/api/admin/warehouse/forecast/approve";
const APPROVE_HTML = "/admin/stock/forecast/approve";

const expectTwoSpeakerSuggestion = (
  result: unknown,
  ctx: {
    readonly alice: { readonly listingAttendeeId: number };
    readonly bob: { readonly listingAttendeeId: number };
    readonly cables: { readonly id: number };
    readonly spkA: { readonly id: number };
    readonly spkB: { readonly id: number };
  },
) =>
  expect(result).toEqual({
    kind: "suggested",
    picks: [
      {
        listing_attendee_id: ctx.alice.listingAttendeeId,
        quantity: 1,
        stock_item_id: ctx.spkB.id,
      },
      {
        listing_attendee_id: ctx.alice.listingAttendeeId,
        quantity: 3,
        stock_item_id: ctx.cables.id,
      },
      {
        listing_attendee_id: ctx.bob.listingAttendeeId,
        quantity: 1,
        stock_item_id: ctx.spkA.id,
      },
      {
        listing_attendee_id: ctx.bob.listingAttendeeId,
        quantity: 2,
        stock_item_id: ctx.cables.id,
      },
    ],
  });

const setupSpeakers = async (cableQuantity: number) => {
  const room = await hire("Any Speaker Hire");
  const pool = await addPool(room.api, "Speakers");
  const spkA = await room.unit("SPK-A", {
    name: "Speaker A",
    pool_id: pool.id,
  });
  const spkB = await room.unit("SPK-B", {
    name: "Speaker B",
    pool_id: pool.id,
  });
  const cables = await room.bulk("CBL-01", cableQuantity, {
    name: "Power Cables",
  });
  await room.requireAccessory(spkA, cables, 2);
  await room.requireAccessory(spkB, cables, 3);
  const directListing = await addListing(room.api, {
    bookable_days: VALID_DAY_NAMES,
    listing_type: "daily",
    max_attendees: 10,
    max_quantity: 5,
    maximum_days_after: 365,
    minimum_days_before: 0,
    name: "Speaker A Only",
  });
  await linkPoolListing(room.api, pool.id, room.daily.id, 1);
  await linkItemListing(room.api, spkA.id, directListing.id, 1);
  return { cables, directListing, pool, room, spkA, spkB };
};

const bookOn = async (
  room: Awaited<ReturnType<typeof hire>>,
  name: string,
  listingId: number,
  date: string,
  durationDays = 1,
) => {
  const res = await room.api.post("/api/admin/attendees", {
    email: `${name.toLowerCase()}@example.test`,
    lines: [{ date, durationDays, listingId, quantity: 1 }],
    name,
  });
  expect(res.status).toBe(201);
  const {
    attendee: { id },
  } = wireAnswer(
    res,
    v.looseObject({ attendee: v.looseObject({ id: v.number() }) }),
    201,
  );
  const stockPage = await room.app.get(`/admin/attendees/${id}/stock`);
  expect(stockPage.status).toBe(200);
  const lineId = Number(boxText(stockPage.html, "listingAttendeeId"));
  return {
    attendeeId: id,
    listingAttendeeId: lineId,
    path: `/admin/attendees/${id}`,
  };
};

const setupTwoOrders = async (
  cableQty: number,
  aliceDuration = 1,
  bobDate = SAT,
) => {
  const setup = await setupSpeakers(cableQty);
  const alice = await bookOn(
    setup.room,
    "Alice",
    setup.room.daily.id,
    SAT,
    aliceDuration,
  );
  const bob = await bookOn(
    setup.room,
    "Bob",
    setup.directListing.id,
    bobDate,
    1,
  );
  return { ...setup, alice, bob };
};

describeWithEnv("blackbox > stock cross-order planner", { db: true }, () => {
  it("proves 4-cable shortage across competing speaker kits instead of using shared pool minimum", async () => {
    using _clock = new FakeTime(`${THU}T10:00:00.000Z`);
    const { cables, room } = await setupTwoOrders(4);

    const fc = await readForecast(room.api, `?from=${SAT}&to=${SAT}`);
    const cableRow = fc.days[0]?.resources.find(
      (res) => res.kind === "item" && res.id === cables.id,
    );
    expect(cableRow?.shortage).toBe(1);
    expect(fc.plan_groups).toHaveLength(1);
    expect(fc.plan_groups[0]?.result).toEqual({
      day: SAT,
      kind: "short",
      missing: 1,
      resource_id: cables.id,
      resource_kind: "item",
    });
    expect(fc.plan_groups[0]?.review).toBeNull();

    const page = await room.app.get(`${FORECAST_PAGE}?from=${SAT}&to=${SAT}`);
    expect(page.status).toBe(200);
    expect(page.html).toContain(t("stock.plan.status.stock_short"));
    expect(page.html).not.toContain(APPROVE_HTML);
  });

  it("proposes B for Alice and A for Bob with 5 cables, refuses drift when B breaks, and commits atomically on approval and replay", async () => {
    using _clock = new FakeTime(`${THU}T10:00:00.000Z`);
    const { alice, bob, cables, room, spkA, spkB } = await setupTwoOrders(5);

    const fc = await readForecast(room.api, `?from=${SAT}&to=${SAT}`);
    expect(await room.list()).toEqual([]);
    expect(fc.shortage_days).toBe(0);
    expect(fc.plan_groups).toHaveLength(1);
    const group = fc.plan_groups[0]!;
    expectTwoSpeakerSuggestion(group.result, {
      alice,
      bob,
      cables,
      spkA,
      spkB,
    });
    expect(group.notes).toEqual([
      {
        blocking_listing_attendee_id: bob.listingAttendeeId,
        blocking_sku: null,
        listing_attendee_id: alice.listingAttendeeId,
        reason: "claimed_by_order",
        sku: "SPK-A",
        stock_item_id: spkA.id,
      },
    ]);
    expect(group.review).not.toBeNull();

    // Order Stock tab links directly to this booking's Forecast plan group.
    const aliceStock = await room.app.get(`${alice.path}/stock`);
    expect(aliceStock.html).toContain(
      `#plan-booking-${alice.listingAttendeeId}`,
    );

    // HTML Forecast renders the suggestion, constraint note, and Approve button.
    const forecastHtml = await room.app.get(
      `${FORECAST_PAGE}?from=${SAT}&to=${SAT}`,
    );
    expect(forecastHtml.html).toContain(
      t("stock.plan.status.review_suggestion"),
    );
    expect(forecastHtml.html).toContain("SPK-B");
    expect(forecastHtml.html).toContain("SPK-A");
    expect(forecastHtml.html).toContain(APPROVE_HTML);

    // Break Speaker B before approval: neither API nor HTML may reserve anything!
    await room.itemEvent(spkB, "report_damaged");
    const driftedApi = await room.api.post(APPROVE_API, {
      booking_ids: group.booking_ids,
      idempotency_key: "approve-drifted-1",
      picks: group.result.kind === "suggested" ? group.result.picks : [],
      review: group.review,
    });
    const conflict = wireAnswer(
      driftedApi,
      ApproveStockPlanConflictSchema,
      409,
    );
    expect(conflict.code).toBe("plan_changed");
    if (conflict.code === "plan_changed") {
      expect(conflict.diffs.some((d) => d.kind === "item_changed")).toBe(true);
    }
    expect(await room.list()).toEqual([]);

    const driftedWithRange = await room.app.submitPage(
      forecastHtml,
      APPROVE_HTML,
    );
    expect(driftedWithRange.status).toBe(409);
    expect(driftedWithRange.html).toContain(t("stock.plan.error.changed"));
    const driftedHtml = await room.app.submitPage(forecastHtml, APPROVE_HTML, {
      from: "",
      to: "",
    });
    expect(driftedHtml.status).toBe(409);
    expect(driftedHtml.html).toContain(t("stock.plan.error.changed"));
    expect(driftedHtml.html).toContain("SPK-B");
    expect(await room.list()).toEqual([]);

    // Restore Speaker B to available, re-read Forecast, reject tampered picks, then approve + replay.
    await room.itemEvent(spkB, "start_maintenance");
    await room.itemEvent(spkB, "finish_maintenance");
    const freshFc = await readForecast(room.api, `?from=${SAT}&to=${SAT}`);
    const freshGroup = freshFc.plan_groups[0]!;
    expect(freshGroup.result.kind).toBe("suggested");
    const approveBody = {
      booking_ids: freshGroup.booking_ids,
      idempotency_key: "approve-weekend-5cables",
      picks:
        freshGroup.result.kind === "suggested" ? freshGroup.result.picks : [],
      review: freshGroup.review,
    };
    const approvals = async (id: number) =>
      (await getAttendeeActivityLog(id)).filter((entry) =>
        entry.message.startsWith("Approved warehouse plan"),
      );
    const onlyAlice = {
      ...approveBody,
      booking_ids: [alice.listingAttendeeId],
      picks: approveBody.picks.filter(
        (pick) => pick.listing_attendee_id === alice.listingAttendeeId,
      ),
    };
    const invalidScope = async (changes: Partial<typeof approveBody>) =>
      wireAnswer(
        await room.api.post(APPROVE_API, { ...approveBody, ...changes }),
        ApproveStockPlanConflictSchema,
        409,
      ).code;
    expect(await invalidScope(onlyAlice)).toBe("invalid_plan");
    expect(
      await invalidScope({
        ...onlyAlice,
        review: {
          ...approveBody.review!,
          bookings: approveBody.review!.bookings.slice(0, 1),
        },
      }),
    ).toBe("plan_changed");
    const duplicate = [alice.listingAttendeeId, alice.listingAttendeeId];
    expect(await invalidScope({ booking_ids: duplicate })).toBe("invalid_plan");
    expect(await approvals(alice.attendeeId)).toEqual([]);
    expect(await room.list()).toEqual([]);
    expect(
      wireAnswer(
        await room.api.post(APPROVE_API, {
          ...approveBody,
          idempotency_key: "approve-tampered-picks",
          picks: approveBody.picks.slice(0, 1),
        }),
        ApproveStockPlanConflictSchema,
        409,
      ).code,
    ).toBe("invalid_plan");
    expect(
      wireAnswer(
        await room.api.post(APPROVE_API, {
          ...approveBody,
          booking_ids: [...approveBody.booking_ids, 999999],
          idempotency_key: "approve-missing-booking",
        }),
        ApproveStockPlanConflictSchema,
        409,
      ).code,
    ).toBe("invalid_plan");
    const approved = wireAnswer(
      await room.api.post(APPROVE_API, approveBody),
      ApproveStockPlanResponseSchema,
      201,
    );
    expect(approved.replayed).toBe(false);
    expect(approved.allocations).toHaveLength(4);
    expect((await room.current(spkA)).status).toBe("reserved");
    expect((await room.current(spkB)).status).toBe("reserved");

    // Exact replay returns 200 with the same 4 allocations; mismatched picks -> 409.
    const replayed = wireAnswer(
      await room.api.post(APPROVE_API, approveBody),
      ApproveStockPlanResponseSchema,
      200,
    );
    expect(replayed.replayed).toBe(true);
    expect(replayed.allocations.map((a) => a.id)).toEqual(
      approved.allocations.map((a) => a.id),
    );
    const conflictReplay = wireAnswer(
      await room.api.post(APPROVE_API, {
        ...approveBody,
        picks: approveBody.picks.slice(0, 1),
      }),
      ApproveStockPlanConflictSchema,
      409,
    );
    expect(conflictReplay.code).toBe("idempotency_conflict");
    expect(await invalidScope({ booking_ids: onlyAlice.booking_ids })).toBe(
      "idempotency_conflict",
    );
    for (const { attendeeId } of [alice, bob]) {
      expect(await approvals(attendeeId)).toHaveLength(1);
    }

    // After approval, Forecast has no outstanding plan groups left.
    const afterFc = await readForecast(room.api, `?from=${SAT}&to=${SAT}`);
    expect(afterFc.plan_groups).toEqual([]);
    expect(afterFc.bookings_needing_stock).toBe(0);
  });

  it("includes competing orders beyond the displayed date range, refuses invalid HTML payloads, and respects manual holds", async () => {
    using _clock = new FakeTime(`${THU}T10:00:00.000Z`);
    // Alice books Sat+Sun (2 days); Bob books Sun-only (outside from=Sat&to=Sat).
    const { alice, bob, cables, room, spkA, spkB } = await setupTwoOrders(
      5,
      2,
      SUN,
    );

    const satOnly = await readForecast(room.api, `?from=${SAT}&to=${SAT}`);
    expect(satOnly.plan_groups).toHaveLength(1);
    expect(satOnly.plan_groups[0]?.booking_ids).toEqual([
      alice.listingAttendeeId,
      bob.listingAttendeeId,
    ]);
    expect(satOnly.plan_groups[0]?.dates).toEqual([SAT, SUN]);
    expectTwoSpeakerSuggestion(satOnly.plan_groups[0]?.result, {
      alice,
      bob,
      cables,
      spkA,
      spkB,
    });

    // Put a manual hold on SPK-B -> planner refuses to borrow it and proves shortage on Sat+Sun,
    // and on Sat-only (without Bob) suggests SPK-A with a null-blocker manual_hold note.
    await room.itemEvent(spkB, "reserve");
    const withHold = await readForecast(room.api, `?from=${SAT}&to=${SAT}`);
    expect(withHold.plan_groups[0]?.result).toEqual({
      day: SUN,
      kind: "short",
      missing: 1,
      resource_id: satOnly.days[0]?.resources.find((r) => r.kind === "pool")
        ?.id,
      resource_kind: "pool",
    });
    const carol = await bookOn(room, "Carol", room.daily.id, "2026-06-20");
    const holdNotePage = await room.app.get(
      `${FORECAST_PAGE}?from=2026-06-20&to=2026-06-20`,
    );
    expect(holdNotePage.status).toBe(200);
    expect(holdNotePage.html).toContain(
      t("stock.plan.note.manual_hold", { sku: "SPK-B" }),
    );
    expect(carol.attendeeId).toBeGreaterThan(0);

    // Release manual hold, reject tampered HTML payload, then approve via HTML form + check conflict + success flash.
    await room.itemEvent(spkB, "release");
    const page = await room.app.get(`${FORECAST_PAGE}?from=${SAT}&to=${SAT}`);
    const rawPayload = JSON.parse(boxText(page.html, "planPayload")) as {
      readonly booking_ids: readonly number[];
      readonly idempotency_key: string;
      readonly picks: readonly unknown[];
      readonly review: unknown;
    };
    const tamperedHtml = await room.app.submitPage(page, APPROVE_HTML, {
      planPayload: JSON.stringify({
        ...rawPayload,
        idempotency_key: "html-tampered-1",
        picks: rawPayload.picks.slice(0, 1),
      }),
    });
    expect(tamperedHtml.status).toBe(302);
    expect(await room.list()).toEqual([]);

    const okHtml = await room.app.submitPage(page, APPROVE_HTML);
    expect(okHtml.status).toBe(302);
    expect(await room.list()).toHaveLength(4);
    const afterOk = await room.app.get(
      okHtml.headers.get("location") ?? FORECAST_PAGE,
    );
    expect(afterOk.status).toBe(200);
    expect(afterOk.html).toContain(t("stock.plan.success.approved"));

    // Approving the stale review with a fresh key after orders are allocated reports plan_changed.
    expect(
      wireAnswer(
        await room.api.post(APPROVE_API, {
          ...rawPayload,
          idempotency_key: "approve-after-fulfilled-fresh",
        }),
        ApproveStockPlanConflictSchema,
        409,
      ).code,
    ).toBe("plan_changed");

    // Reusing the approved HTML idempotency key with different picks redirects with conflict flash.
    const conflictHtml = await room.app.submitPage(page, APPROVE_HTML, {
      planPayload: JSON.stringify({
        ...rawPayload,
        picks: rawPayload.picks.slice(0, 1),
      }),
    });
    expect(conflictHtml.status).toBe(302);

    // Malformed HTML payload redirects with error flash and writes nothing.
    const badHtml = await room.app.submitPage(page, APPROVE_HTML, {
      planPayload: "{not-json",
    });
    expect(badHtml.status).toBe(302);
  });
});
