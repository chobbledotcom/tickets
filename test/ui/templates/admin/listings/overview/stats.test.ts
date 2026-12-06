import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { ListingOverviewStats } from "#db/listing-overview-stats.ts";
import {
  overviewStatsFromAttendees,
  overviewStatsFromDbStats,
} from "#templates/admin/listings/overview.tsx";
import { testAttendee, testListingWithCount } from "#test-utils/factories.ts";

// Direct assertions on the two stat builders behind the Overview tab's
// numbers, with figures chosen so wrong arithmetic cannot land on the answer.
describe("overviewStatsFromAttendees", () => {
  it("reports zero complete revenue for a free listing", () => {
    const stats = overviewStatsFromAttendees(
      testListingWithCount({ attendeeCount: 1, unitPrice: 0 }),
      [testAttendee()],
    );
    expect(stats.completeRevenue).toBe(0);
  });
});

describe("overviewStatsFromDbStats", () => {
  const stats: ListingOverviewStats = {
    completeQuantitySum: 8,
    incompleteQuantity: 2,
    incompleteSales: 200,
    rowsCheckedIn: 1,
    rowsTotal: 3,
    ticketsCheckedIn: 2,
    ticketsTotal: 8,
  };

  it("subtracts the incomplete quantity from the attendee count", () => {
    expect(overviewStatsFromDbStats(stats, 10, 1000, true).adjustedCount).toBe(
      8,
    );
  });

  it("paid listing revenue is gross sales minus incomplete sales", () => {
    expect(
      overviewStatsFromDbStats(stats, 10, 1000, true).completeRevenue,
    ).toBe(800);
  });

  it("free listing revenue is zero whatever the sales figures say", () => {
    expect(
      overviewStatsFromDbStats(stats, 10, 1000, false).completeRevenue,
    ).toBe(0);
  });
});
