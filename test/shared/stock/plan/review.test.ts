import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { diffPlanReviewFacts } from "#shared/stock/plan/decision.ts";
import {
  activeUsageOnDay,
  intersectDeficits,
  provenLeafDeficit,
} from "#shared/stock/plan/explain.ts";
import {
  ApproveStockPlanBodySchema,
  PLAN_DIFF_KEYS,
  PLAN_NOTE_KEYS,
  PLAN_STATUS_KEYS,
  PlanResultSchema,
  PlanReviewSnapshotSchema,
  planReviewFromWire,
} from "#shared/stock/plan/result.ts";
import {
  buildGroupReviewFacts,
  canonicalPicksEqual,
} from "#shared/stock/plan/review.ts";
import {
  type PlanCatalog,
  verifyGroupPlan,
} from "#shared/stock/plan/verify.ts";
import { serializeWire } from "#shared/stock/wire.ts";
import {
  JUNE_SAT,
  JUNE_SUN,
  juneDay,
  stockAllocation,
  stockDemandItem,
  stockKitLink,
  stockPlanBooking,
} from "#test-utils/stock-fixtures.ts";

const THU = juneDay(11);
const FRI = juneDay(12);
const SAT = juneDay(13);
const SUN = juneDay(14);

const catalog = (
  cableQty = 5,
  spkBStatus: "available" | "maintenance" | "reserved" = "available",
): PlanCatalog => ({
  itemLinks: [
    { listingId: 2, quantityRequired: 1, stockItemId: 1 },
    { listingId: 2, quantityRequired: 1, stockItemId: 3 },
  ],
  items: [
    stockDemandItem(1, { name: "Speaker A", poolId: 10, sku: "SPK-A" }),
    stockDemandItem(2, {
      name: "Speaker B",
      poolId: 10,
      sku: "SPK-B",
      status: spkBStatus,
    }),
    stockDemandItem(3, {
      name: "Power Cables",
      quantity: cableQty,
      sku: "CBL-01",
      trackingMode: "bulk",
    }),
  ],
  kitLinks: [
    stockKitLink(1, 3, { quantityRequired: 2 }),
    stockKitLink(2, 3, { quantityRequired: 3 }),
  ],
  poolLinks: [
    { listingId: 1, poolId: 10, quantityRequired: 1 },
    { listingId: 3, poolId: 10, quantityRequired: 1 },
  ],
});

describe("plan review schemas, snapshots, verifier, and deficit helpers", () => {
  it("validates PlanResultSchema and ApproveStockPlanBodySchema and round-trips wire reviews", () => {
    expect(Object.keys(PLAN_STATUS_KEYS).toSorted()).toEqual([
      "incompatible",
      "not_verified",
      "short",
      "suggested",
    ]);
    expect(Object.keys(PLAN_NOTE_KEYS).toSorted()).toEqual([
      "accessory_shortage",
      "claimed_by_order",
      "manual_hold",
      "out_of_service",
    ]);
    expect(Object.keys(PLAN_DIFF_KEYS).toSorted()).toEqual([
      "allocation_changed",
      "booking_changed",
      "hold_changed",
      "item_changed",
      "link_changed",
    ]);
    expect(
      v.safeParse(PlanResultSchema, {
        kind: "suggested",
        picks: [{ listing_attendee_id: 1, quantity: 1, stock_item_id: 2 }],
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(PlanResultSchema, { kind: "suggested", picks: [] }).success,
    ).toBe(false);
    expect(
      v.safeParse(PlanResultSchema, {
        day: SAT,
        kind: "short",
        missing: 1,
        resource_id: 3,
        resource_kind: "item",
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(PlanResultSchema, {
        day: "not-a-date",
        kind: "short",
        missing: 1,
        resource_id: 3,
        resource_kind: "item",
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(PlanResultSchema, { kind: "incompatible" }).success,
    ).toBe(true);
    expect(
      v.safeParse(PlanResultSchema, { extra: 1, kind: "incompatible" }).success,
    ).toBe(false);
    expect(
      v.safeParse(PlanResultSchema, { kind: "not_verified" }).success,
    ).toBe(true);
    expect(
      v.safeParse(PlanResultSchema, { kind: "not_verified", missing: 1 })
        .success,
    ).toBe(false);

    const validReview = {
      allocations: [
        {
          id: 9,
          listing_attendee_id: 1,
          quantity: 1,
          revision: 2,
          status: "reserved" as const,
          stock_item_id: 3,
          window: null,
        },
      ],
      bookings: [
        {
          attendee_id: 1,
          listing_attendee_id: 1,
          listing_id: 1,
          quantity: 1,
          refunded: false,
          window: { end_day: SUN, start_day: SAT },
        },
      ],
      holds: [
        {
          quantity: 2,
          stock_item_id: 3,
          window: { end_day: SUN, start_day: FRI },
        },
      ],
      item_links: [{ listing_id: 2, quantity_required: 1, stock_item_id: 1 }],
      items: [
        {
          id: 2,
          pool_id: 10,
          quantity: 1,
          revision: 1,
          sku: "SPK-B",
          status: "available" as const,
          tracking_mode: "unit" as const,
        },
      ],
      kit_links: [
        {
          accessory_item_id: 3,
          parent_item_id: 2,
          quantity_required: 3,
          required_in_kit: true,
        },
      ],
      pool_links: [{ listing_id: 1, pool_id: 10, quantity_required: 1 }],
      today: THU,
    };
    expect(
      v.safeParse(ApproveStockPlanBodySchema, {
        booking_ids: [1],
        idempotency_key: "approve-1",
        picks: [{ listing_attendee_id: 1, quantity: 1, stock_item_id: 2 }],
        review: validReview,
      }).success,
    ).toBe(true);
    expect(
      v.safeParse(ApproveStockPlanBodySchema, {
        booking_ids: [],
        idempotency_key: "approve-1",
        picks: [{ listing_attendee_id: 1, quantity: 1, stock_item_id: 2 }],
        review: validReview,
      }).success,
    ).toBe(false);
    expect(
      serializeWire(PlanReviewSnapshotSchema)(planReviewFromWire(validReview)),
    ).toEqual(validReview);
  });

  it("rejects every invalid pick failure mode in verifyGroupPlan", () => {
    const base = catalog(4);
    const bookings = [stockPlanBooking(1, 1), stockPlanBooking(2, 2)];
    const verify = (
      picks: Parameters<typeof verifyGroupPlan>[0]["picks"],
      overrides?: Partial<Parameters<typeof verifyGroupPlan>[0]>,
    ) =>
      verifyGroupPlan({
        allocations: [],
        bookings,
        catalog: base,
        picks,
        today: THU,
        ...overrides,
      });

    expect(verify([])).toEqual({ error: "invalid_pick", ok: false });
    expect(
      verify([{ listingAttendeeId: 99, quantity: 1, stockItemId: 1 }]),
    ).toEqual({ error: "invalid_pick", ok: false });
    expect(
      verify([{ listingAttendeeId: 1, quantity: 2, stockItemId: 1 }]),
    ).toEqual({ error: "invalid_pick", ok: false });
    expect(
      verify([
        { listingAttendeeId: 1, quantity: 1, stockItemId: 2 },
        { listingAttendeeId: 1, quantity: 1, stockItemId: 2 },
      ]),
    ).toEqual({ error: "duplicate_pick", ok: false });
    expect(
      verify([{ listingAttendeeId: 1, quantity: 1, stockItemId: 2 }], {
        bookings: [stockPlanBooking(1, 1)],
        catalog: catalog(5, "maintenance"),
      }),
    ).toEqual({ error: "item_unavailable", ok: false });
    expect(
      verify(
        [
          { listingAttendeeId: 1, quantity: 1, stockItemId: 2 },
          { listingAttendeeId: 1, quantity: 3, stockItemId: 3 },
        ],
        {
          bookings: [stockPlanBooking(1, 1)],
          catalog: {
            ...base,
            holds: [
              { firstDay: THU, lastDay: SAT, quantity: 1, stockItemId: 2 },
            ],
          },
        },
      ),
    ).toEqual({ error: "manual_hold", ok: false });
    expect(
      verify([{ listingAttendeeId: 1, quantity: 3, stockItemId: 3 }]),
    ).toEqual({ error: "incomplete_booking", ok: false });
    expect(
      verify([
        { listingAttendeeId: 1, quantity: 1, stockItemId: 2 },
        { listingAttendeeId: 1, quantity: 3, stockItemId: 3 },
      ]),
    ).toEqual({ error: "incomplete_booking", ok: false });
    const twoSpeakerPicks = (aliceSpeaker: number) => [
      { listingAttendeeId: 1, quantity: 1, stockItemId: aliceSpeaker },
      { listingAttendeeId: 1, quantity: 2, stockItemId: 3 },
      { listingAttendeeId: 2, quantity: 1, stockItemId: 1 },
      { listingAttendeeId: 2, quantity: 2, stockItemId: 3 },
    ];
    expect(verify(twoSpeakerPicks(2))).toEqual({
      error: "extra_or_mismatch_pick",
      ok: false,
    });
    expect(verify(twoSpeakerPicks(1))).toEqual({
      error: "capacity_conflict",
      ok: false,
    });
  });

  it("counts a required accessory in the same pool once and preserves fixed credits", () => {
    const kit = {
      ...catalog(),
      itemLinks: [],
      items: [1, 2, 3].map((id) => stockDemandItem(id, { poolId: 10 })),
      kitLinks: [stockKitLink(2, 1)],
    };
    const verify = (ids: number[], fixed: number[]) =>
      verifyGroupPlan({
        allocations: fixed.map((id) => ({
          ...stockAllocation(1, id),
          window: JUNE_SAT,
        })),
        bookings: [stockPlanBooking(1, 1)],
        catalog: kit,
        picks: ids.map((stockItemId) => ({
          listingAttendeeId: 1,
          quantity: 1,
          stockItemId,
        })),
        today: THU,
      });
    expect(verify([1, 2], []).ok).toBe(true);
    expect(verify([1], [2]).ok).toBe(true);
    expect(verify([3, 1], [2])).toEqual({
      error: "extra_or_mismatch_pick",
      ok: false,
    });
    expect(verify([1, 2, 3], []).ok).toBe(false);
  });

  it("diffs added, removed, and changed review facts and intersects multi-day deficits", () => {
    const picksA = [
      { listingAttendeeId: 2, quantity: 1, stockItemId: 1 },
      { listingAttendeeId: 1, quantity: 3, stockItemId: 3 },
      { listingAttendeeId: 3, quantity: 1, stockItemId: 2 },
    ];
    expect(canonicalPicksEqual(picksA, picksA.toReversed())).toBe(true);
    expect(canonicalPicksEqual(picksA, [picksA[0]!])).toBe(false);

    const baseCatalog = {
      ...catalog(5),
      items: [
        ...catalog(5).items,
        stockDemandItem(4, {
          name: "Clamp",
          quantity: 5,
          sku: "CLP-01",
          trackingMode: "bulk",
        }),
      ],
      kitLinks: [
        ...catalog(5).kitLinks,
        {
          accessoryItemId: 4,
          packedInsideParent: false,
          parentItemId: 1,
          quantityRequired: 1,
          requiredInKit: true,
        },
      ],
    };
    const baseFacts = buildGroupReviewFacts({
      allocations: [
        {
          id: 5,
          listingAttendeeId: 1,
          quantity: 1,
          revision: 1,
          status: "reserved",
          stockItemId: 3,
          window: JUNE_SAT,
        },
        {
          id: 2,
          listingAttendeeId: 2,
          quantity: 1,
          revision: 1,
          status: "reserved",
          stockItemId: 3,
          window: JUNE_SAT,
        },
      ],
      bookings: [
        stockPlanBooking(1, 1),
        stockPlanBooking(2, 2),
        stockPlanBooking(3, 3),
      ],
      catalog: baseCatalog,
      today: THU,
    });
    expect(
      diffPlanReviewFacts(
        baseFacts,
        {
          ...baseFacts,
          bookings: [...baseFacts.bookings].toReversed(),
        },
        picksA,
      ),
    ).toEqual([]);

    const drifted = buildGroupReviewFacts({
      allocations: [
        {
          id: 5,
          listingAttendeeId: 1,
          quantity: 2,
          revision: 2,
          status: "checked_out",
          stockItemId: 3,
          window: JUNE_SAT,
        },
        {
          id: 7,
          listingAttendeeId: 2,
          quantity: 1,
          revision: 1,
          status: "reserved",
          stockItemId: 1,
          window: JUNE_SAT,
        },
      ],
      bookings: [
        { ...stockPlanBooking(1, 1, JUNE_SUN, 2), refunded: true },
        stockPlanBooking(4, 2),
      ],
      catalog: {
        ...catalog(5, "maintenance"),
        itemLinks: [{ listingId: 2, quantityRequired: 2, stockItemId: 1 }],
        kitLinks: [
          stockKitLink(1, 3, { quantityRequired: 2, requiredInKit: false }),
        ],
        poolLinks: [{ listingId: 1, poolId: 10, quantityRequired: 2 }],
      },
      today: SAT,
    });
    const diffs = diffPlanReviewFacts(baseFacts, drifted, picksA);
    expect(new Set(diffs.map((d) => d.kind))).toEqual(
      new Set([
        "allocation_changed",
        "booking_changed",
        "item_changed",
        "link_changed",
      ]),
    );
    expect(diffs).toContainEqual({
      detail: expect.stringMatching(/SPK-B.*→.*SPK-B.*Under maintenance/),
      kind: "item_changed",
    });

    // Extra checked-out custody on an early loan counts on intervening days, not unrelated days.
    const earlyLoan = [
      {
        listingAttendeeId: 1,
        quantity: 1,
        status: "checked_out" as const,
        stockItemId: 1,
        window: JUNE_SUN,
      },
    ];
    expect(activeUsageOnDay(earlyLoan, FRI, THU)).toBe(1);
    expect(activeUsageOnDay(earlyLoan, THU, FRI)).toBe(0);

    // intersectDeficits drops unshared days and unshared items while taking minimum excess.
    const left = new Map([
      [FRI, new Map([[3, 2]])],
      [
        SAT,
        new Map([
          [3, 4],
          [4, 2],
        ]),
      ],
    ]);
    const right = new Map([
      [SAT, new Map([[3, 2]])],
      [SUN, new Map([[3, 1]])],
    ]);
    expect(intersectDeficits(left, right)).toEqual(
      new Map([[SAT, new Map([[3, 2]])]]),
    );
    expect(
      intersectDeficits(left, new Map([[SAT, new Map([[9, 1]])]])),
    ).toEqual(new Map());
    expect(
      provenLeafDeficit(
        1,
        new Map([
          [
            SAT,
            new Map([
              [5, 1],
              [3, 2],
            ]),
          ],
        ]),
      ),
    ).toEqual({
      day: SAT,
      kind: "short",
      missing: 2,
      resourceId: 3,
      resourceKind: "item",
    });
  });
});
