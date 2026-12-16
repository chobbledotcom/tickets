import { sumOf } from "#fp";
import {
  corruptOneFact,
  type TlaFact,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
import { decidePlanApproval } from "#shared/stock/plan/approval.ts";
import type { ProposedPick } from "#shared/stock/plan/result.ts";
import { buildGroupReviewFacts } from "#shared/stock/plan/review.ts";
import {
  JUNE_FRI,
  stockDemandItem,
  stockPlanBooking,
} from "#test-utils/stock-fixtures.ts";

const fields = {
  accepted: "Bool",
  firstPicks: "Int",
  firstUnits: "Int",
  reviewSecond: "Bool",
  secondPicks: "Int",
  secondUnits: "Int",
  targetSecond: "Bool",
} as const;

type ApprovalFact = TlaFact<typeof fields>;

/** Each order needs one speaker. A spare third speaker makes excess demand
 * observable even when every individual pick passes its capacity check. */
const input = {
  allocations: [],
  bookings: [stockPlanBooking(1, 1), stockPlanBooking(2, 1)],
  catalog: {
    itemLinks: [],
    items: [1, 2, 3].map((id) => stockDemandItem(id, { poolId: 1 })),
    kitLinks: [],
    poolLinks: [{ listingId: 1, poolId: 1, quantityRequired: 1 }],
  },
  today: JUNE_FRI.startDay,
};

const review = buildGroupReviewFacts(input);
const first = { listingAttendeeId: 1, quantity: 1, stockItemId: 1 };
const second = { listingAttendeeId: 2, quantity: 1, stockItemId: 2 };
const units = (id: number, picks: readonly ProposedPick[]) =>
  sumOf((p: ProposedPick) => (p.listingAttendeeId === id ? p.quantity : 0))(
    picks,
  );

const observe = (
  bookingIds: readonly number[],
  picks: readonly ProposedPick[],
  bookings = review.bookings,
): ApprovalFact => {
  const result = decidePlanApproval(
    {
      bookingIds,
      idempotencyKey: "speaker-plan",
      picks,
      review: { ...review, bookings },
    },
    input,
  );
  const batch = result.ok ? result.value.sortedPicks : [];
  return {
    accepted: result.ok,
    firstPicks: units(1, picks),
    firstUnits: units(1, batch),
    reviewSecond: bookings.some((b) => b.listingAttendeeId === 2),
    secondPicks: units(2, picks),
    secondUnits: units(2, batch),
    targetSecond: bookingIds.includes(2),
  };
};

const facts = [
  observe([2, 1], [second, first]),
  observe([1], [first]),
  observe([1], [first], review.bookings.slice(0, 1)),
  observe([1, 2], [first]),
  observe([1, 2], [first, second, { ...first, stockItemId: 3 }]),
];

export const approvalTable = (fault?: "partial" | "surplus") => {
  const rows =
    fault === undefined
      ? facts
      : corruptOneFact(
          facts,
          (fact) =>
            fault === "partial"
              ? fact.reviewSecond && !fact.targetSecond
              : fact.firstPicks > 1,
          `Missing ${fault} approval`,
          (fact) => ({
            ...fact,
            accepted: true,
            firstUnits: fact.firstPicks,
            secondUnits: fact.secondPicks,
          }),
        );
  return tlaRecords("ApprovalFacts", fields, rows);
};
