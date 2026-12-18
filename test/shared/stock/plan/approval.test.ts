import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { computeStockForecast } from "#shared/stock/forecast/compute.ts";
import { poolKitCredits } from "#shared/stock/forecast/pool-credits.ts";
import {
  approvalActivities,
  approvalScope,
  decidePlanApproval,
  matchesPlanReplay,
} from "#shared/stock/plan/approval.ts";
import { diffPlanReviewFacts } from "#shared/stock/plan/decision.ts";
import { buildGroupReviewFacts } from "#shared/stock/plan/review.ts";
import type { PlanSnapshotInput } from "#shared/stock/plan/verify.ts";
import {
  JUNE_FRI,
  JUNE_SAT,
  JUNE_SUN,
  stockAllocation,
  stockDemandItem,
  stockForecastBooking,
  stockKitLink,
  stockPlanBooking,
} from "#test-utils/stock-fixtures.ts";

const SAT = JUNE_SAT.startDay;
const selected = { listingAttendeeId: 7, quantity: 1, stockItemId: 1 };
const chosen = stockDemandItem(1, { poolId: 10, sku: "A" });
const spare = stockDemandItem(2, { poolId: 10, sku: "B" });
const saturday = {
  allocations: [],
  bookings: [stockPlanBooking(7, 11)],
  catalog: {
    itemLinks: [],
    items: [chosen, spare],
    kitLinks: [],
    poolLinks: [{ listingId: 11, poolId: 10, quantityRequired: 1 }],
  },
  today: JUNE_FRI.startDay,
} satisfies PlanSnapshotInput;
const commandFor = (input: PlanSnapshotInput) => ({
  bookingIds: [7],
  idempotencyKey: "saturday-lights",
  picks: [selected],
  review: buildGroupReviewFacts(input),
});

it("requires the same complete scope for approval and replay", () => {
  const command = commandFor(saturday);
  const { review } = command;
  const duplicate = {
    ...review,
    bookings: [...review.bookings, ...review.bookings],
  };
  const other = { ...selected, listingAttendeeId: 8 };
  for (const invalid of [
    { ...command, review: { ...review, bookings: [] } },
    { ...command, bookingIds: [8] },
    { ...command, picks: [other] },
    { ...command, picks: [] },
    {
      ...command,
      bookingIds: [7, 8],
      picks: [selected, other],
      review: duplicate,
    },
  ]) {
    expect(approvalScope(invalid)).toBeNull();
    expect(matchesPlanReplay(invalid, [selected])).toBe(false);
  }
  expect(matchesPlanReplay(command, [{ ...selected, quantity: 2 }])).toBe(
    false,
  );
  expect(matchesPlanReplay(command, [selected])).toBe(true);
});

it("ignores changes to unused choices and outside dates but checks the original picks", () => {
  const command = commandFor(saturday);
  const live = {
    ...saturday,
    allocations: [
      { ...stockAllocation(8, 1), window: JUNE_SUN },
      { ...stockAllocation(9, 2), window: JUNE_SAT },
    ],
    catalog: {
      ...saturday.catalog,
      holds: [
        { firstDay: SAT, lastDay: SAT, quantity: 1, stockItemId: 2 },
        {
          firstDay: JUNE_FRI.startDay,
          lastDay: JUNE_FRI.startDay,
          quantity: 1,
          stockItemId: 1,
        },
      ],
      items: [
        { ...spare, sku: "NEW-B", status: "damaged" },
        { ...chosen, revision: 3, status: "reserved" },
        stockDemandItem(3),
      ],
      kitLinks: [
        stockKitLink(2, 3),
        stockKitLink(1, 2, { requiredInKit: false }),
      ],
    },
    today: SAT,
  } satisfies PlanSnapshotInput;
  expect(decidePlanApproval(approvalScope(command), live)).toMatchObject({
    ok: true,
    value: { sortedPicks: [selected] },
  });
  const extra = { ...command, picks: [selected, selected] };
  expect(decidePlanApproval(approvalScope(extra), live)).toEqual({
    error: { code: "invalid_plan" },
    ok: false,
  });
});

it("distinguishes an early loan, an undated assignment and checkout without an order", () => {
  const command = commandFor(saturday);
  const checkedOut = { ...chosen, status: "checked_out" as const };
  const live = {
    ...saturday,
    catalog: { ...saturday.catalog, items: [checkedOut, spare] },
  };
  const approve = (allocations: PlanSnapshotInput["allocations"]) =>
    decidePlanApproval(approvalScope(command), { ...live, allocations });
  const loan = stockAllocation(8, 1, { status: "checked_out" });
  const conflict = (kind: string, detail: RegExp) => ({
    error: {
      code: "plan_changed",
      diffs: [{ detail: expect.stringMatching(detail), kind }],
    },
    ok: false,
  });
  expect(approve([{ ...loan, window: JUNE_SUN }])).toEqual(
    conflict("allocation_changed", /Order #8, A ×1, Sunday .*Checked out/),
  );
  expect(approve([{ ...loan, window: null }])).toEqual(
    conflict("allocation_changed", /Order #8, A ×1, No date, Checked out/),
  );
  expect(approve([])).toEqual(
    conflict("item_changed", /Usable stock →.*Checked out/),
  );
});

it("identifies a removed accessory by number when the review omits its SKU", () => {
  const live = buildGroupReviewFacts(saturday);
  const review = { ...live, kitLinks: [stockKitLink(1, 37)] };
  expect(diffPlanReviewFacts(review, live, [selected])).toEqual([
    { detail: "A · #37 · ×1 → —", kind: "link_changed" },
  ]);
});

it("rechecks overlapping quantities even when the batch still fits", () => {
  const batch = stockDemandItem(3, { quantity: 10, trackingMode: "bulk" });
  const hold = { firstDay: SAT, lastDay: SAT, quantity: 2, stockItemId: 3 };
  const allocation = { ...stockAllocation(9, 3), window: JUNE_SAT };
  const input = {
    ...saturday,
    allocations: [allocation],
    catalog: {
      ...saturday.catalog,
      holds: [hold, hold],
      items: [chosen, batch],
      kitLinks: [stockKitLink(1, 3)],
    },
  };
  const reviewed = buildGroupReviewFacts(input);
  const picks = [selected, { ...selected, stockItemId: 3 }];
  const compare = (live: PlanSnapshotInput) =>
    diffPlanReviewFacts(reviewed, buildGroupReviewFacts(live), picks);
  const holds = [{ ...hold, quantity: 4 }];
  expect(
    compare({
      ...input,
      allocations: [{ ...allocation, revision: 9 }],
      catalog: { ...input.catalog, holds },
    }),
  ).toEqual([]);
  const changed = compare({
    ...input,
    allocations: [{ ...allocation, quantity: 3 }],
    catalog: { ...input.catalog, holds: [hold] },
  });
  expect(changed).toEqual([
    {
      detail: expect.stringMatching(/SKU-3 ×1.*→.*SKU-3 ×3/),
      kind: "allocation_changed",
    },
    {
      detail: expect.stringMatching(/SKU-3 .*×4 → ×2/),
      kind: "hold_changed",
    },
  ]);
});

const forecastBooking = (
  listingAttendeeId: number,
  listingId: number,
  refunded = false,
) =>
  stockForecastBooking(listingAttendeeId, {
    listingId,
    refunded,
    window: JUNE_SAT,
  });

it("refuses approval if a nested kit now exceeds the safe quantity", () => {
  const ids = [1, 2, 3, 4, 5];
  const input = {
    allocations: [],
    bookings: [stockPlanBooking(7, 11)],
    catalog: {
      itemLinks: [{ listingId: 11, quantityRequired: 1, stockItemId: 1 }],
      items: ids.map((id) => stockDemandItem(id)),
      kitLinks: ids.slice(1).map((id) => stockKitLink(id - 1, id)),
      poolLinks: [],
    },
    today: JUNE_SAT.startDay,
  };
  const command = {
    bookingIds: [7],
    idempotencyKey: "approval-before-kit-change",
    picks: ids.map((stockItemId) => ({
      listingAttendeeId: 7,
      quantity: 1,
      stockItemId,
    })),
    review: buildGroupReviewFacts(input),
  };
  const approved = decidePlanApproval(approvalScope(command), input);
  expect(approved).toMatchObject({
    ok: true,
    value: { sortedPicks: command.picks },
  });
  expect(
    approvalActivities(
      {
        bookings: [stockPlanBooking(7, 11)],
        idempotencyKey: "k",
        sortedPicks: [{ listingAttendeeId: 7, quantity: 3, stockItemId: 1 }],
      },
      new Map([[11, "Stage"]]),
    )[0]?.message,
  ).toBe("Approved warehouse plan (1 assignment) on 'Stage'");
  expect(
    approvalActivities(
      {
        bookings: [stockPlanBooking(7, 11)],
        idempotencyKey: "k",
        sortedPicks: [
          { listingAttendeeId: 7, quantity: 1, stockItemId: 1 },
          { listingAttendeeId: 7, quantity: 1, stockItemId: 2 },
        ],
      },
      new Map([[11, "Stage"]]),
    )[0]?.message,
  ).toBe("Approved warehouse plan (2 assignments) on 'Stage'");
  expect(
    approvalScope({
      ...command,
      bookingIds: [9, 7],
      picks: [
        ...command.picks,
        { listingAttendeeId: 9, quantity: 1, stockItemId: 1 },
      ],
      review: {
        ...command.review,
        bookings: [...command.review.bookings, stockPlanBooking(9, 11)],
      },
    })?.targetIds,
  ).toEqual([7, 9]);
  const kitLinks = input.catalog.kitLinks.map((link) => ({
    ...link,
    quantityRequired: 9999,
  }));
  const missing = approvalScope({ ...command, bookingIds: [] });
  expect(decidePlanApproval(missing, input)).toEqual({
    error: { code: "invalid_plan" },
    ok: false,
  });
  expect(
    decidePlanApproval(approvalScope(command), {
      ...input,
      catalog: { ...input.catalog, kitLinks },
    }),
  ).toEqual({
    error: { code: "invalid_plan" },
    ok: false,
  });
});

it("avoids double-reporting a pool shortage when a direct item's kit accessory is in that pool", () => {
  const forecast = computeStockForecast({
    allocations: [],
    bookings: [forecastBooking(1, 101), forecastBooking(2, 102)],
    days: [SAT],
    itemLinks: [{ listingId: 101, quantityRequired: 1, stockItemId: 1 }],
    items: [
      stockDemandItem(1, { name: "Camera", sku: "CAM-1" }),
      stockDemandItem(2, { name: "Lens A", poolId: 10, sku: "LENS-A" }),
    ],
    kitLinks: [stockKitLink(1, 2)],
    poolLinks: [{ listingId: 102, poolId: 10, quantityRequired: 1 }],
    pools: [{ id: 10, name: "Lenses" }],
    today: SAT,
  });
  const resources = forecast.days[0]?.resources ?? [];
  expect(resources.find((r) => r.kind === "item" && r.id === 2)).toMatchObject({
    needed: 1,
    shortage: 0,
    usableSupply: 1,
  });
  expect(resources.find((r) => r.kind === "pool" && r.id === 10)).toMatchObject(
    { needed: 1, shortage: 1, usableSupply: 0 },
  );
});

it("keeps a fixed pool-member root credited to its pool when a suggested pick implies the same item", () => {
  const forecast = computeStockForecast({
    allocations: [
      {
        listingAttendeeId: 1,
        quantity: 1,
        status: "reserved",
        stockItemId: 2,
      },
    ],
    bookings: [forecastBooking(1, 101)],
    days: [SAT],
    itemLinks: [],
    items: [
      stockDemandItem(1, {
        name: "Unit A",
        poolId: 10,
        quantity: 2,
        sku: "A",
        trackingMode: "bulk",
      }),
      stockDemandItem(2, {
        name: "Unit B",
        poolId: 10,
        quantity: 2,
        sku: "B",
        trackingMode: "bulk",
      }),
    ],
    kitLinks: [stockKitLink(1, 2)],
    poolLinks: [{ listingId: 101, poolId: 10, quantityRequired: 2 }],
    pools: [{ id: 10, name: "Pool 10" }],
    today: SAT,
  });
  const resources = forecast.days[0]?.resources ?? [];
  expect(resources.find((r) => r.kind === "pool" && r.id === 10)).toMatchObject(
    { allocated: 1, needed: 2, unassigned: 1 },
  );
  expect(resources.find((r) => r.kind === "item" && r.id === 2)).toMatchObject({
    allocated: 0,
    needed: 1,
    unassigned: 1,
  });
});

it("breaks independent poolKitCredits ties deterministically regardless of map order", () => {
  const itemsById = new Map([
    [1, { poolId: 10 }],
    [2, { poolId: 10 }],
  ]);
  const requiredFor = (id: number) =>
    id === 1
      ? [{ itemId: 101, quantityRequired: 2 }]
      : [{ itemId: 101, quantityRequired: 3 }];
  const run = (pairs: readonly (readonly [number, number])[]) =>
    poolKitCredits({
      childrenOf: () => [],
      directNeeds: new Map(),
      fixedByItem: new Map(pairs),
      itemsById,
      pools: new Map([[10, 1]]),
      requiredFor,
    });
  expect(
    run([
      [1, 1],
      [2, 1],
    ]),
  ).toEqual(
    run([
      [2, 1],
      [1, 1],
    ]),
  );
});

it("does not inflate out-of-service accessory shortage with a refunded booking's active hold", () => {
  const forecast = computeStockForecast({
    allocations: [
      {
        listingAttendeeId: 1,
        quantity: 2,
        status: "reserved",
        stockItemId: 2,
      },
    ],
    bookings: [forecastBooking(1, 102, true), forecastBooking(2, 101)],
    days: [SAT],
    itemLinks: [],
    items: [
      stockDemandItem(1, { name: "Speaker", poolId: 10, sku: "SPK-1" }),
      stockDemandItem(2, {
        name: "Cable",
        quantity: 2,
        sku: "CBL-1",
        status: "maintenance",
        trackingMode: "bulk",
      }),
    ],
    kitLinks: [stockKitLink(1, 2, { quantityRequired: 2 })],
    poolLinks: [{ listingId: 101, poolId: 10, quantityRequired: 1 }],
    pools: [{ id: 10, name: "Speakers" }],
    today: SAT,
  });
  expect(
    forecast.days[0]?.resources.find((r) => r.kind === "item" && r.id === 2),
  ).toMatchObject({ needed: 2, shortage: 2, unassigned: 2, usableSupply: 0 });
});
