import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { decidePlanApproval } from "#shared/stock/plan/approval.ts";
import { buildGroupReviewFacts } from "#shared/stock/plan/review.ts";
import {
  JUNE_SAT,
  stockDemandItem,
  stockKitLink,
  stockPlanBooking,
} from "#test-utils/stock-fixtures.ts";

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
  expect(decidePlanApproval(command, input)).toMatchObject({
    ok: true,
    value: { sortedPicks: command.picks },
  });
  const kitLinks = input.catalog.kitLinks.map((link) => ({
    ...link,
    quantityRequired: 9999,
  }));
  expect(
    decidePlanApproval(command, {
      ...input,
      catalog: { ...input.catalog, kitLinks },
    }),
  ).toEqual({
    error: { code: "invalid_plan" },
    ok: false,
  });
});
