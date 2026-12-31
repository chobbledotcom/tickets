/** An attendee merge keeps each subscription plan, and refuses to throw away a
 * booking whose subscription still charges. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import { copiedBookingColumns } from "#features/attendees/merge-booking-copy.ts";
import { droppedSubscriptionErrors } from "#features/attendees/merge-subscription-rows.ts";
import type { AttendeeMergeDiffBookingItem } from "#features/attendees/merge-types.ts";
import type { SubscriptionStatus } from "#features/subscriptions/plan.ts";
import { camelCaseKeys } from "#shared/column-names.ts";
import { bookingRow } from "#test-utils/factories.ts";

const LIVE_ERROR =
  "Listing #5: This order has a subscription that still charges. Cancel the subscription first.";

const row = (status: SubscriptionStatus | ""): ListingAttendeeRow =>
  bookingRow({
    listing_id: 5,
    subscription_id: status === "" ? "" : "sub_ada",
    subscription_status: status,
  });

const item = (
  source: SubscriptionStatus | "",
  target: SubscriptionStatus | "" | null,
): AttendeeMergeDiffBookingItem => ({
  conflictClass: target === null ? "moveable" : "duplicate",
  listingId: 5,
  packageGroupId: 0,
  parentListingId: 0,
  sourceBooking: row(source),
  sourceSaleAmount: 0,
  startAt: null,
  targetBooking: target === null ? null : row(target),
  targetSaleAmount: 0,
});

const copies = () => true;
const keeps = () => false;

/** Every column a copy keeps, each with a value that differs from the
 * default row. */
const COPIED = {
  attachment_downloads: 2,
  end_at: "2026-06-02",
  ledger_event_group: "grp",
  listing_id: 5,
  order_token: "ord",
  package_group_id: 3,
  parent_listing_id: 4,
  quantity: 2,
  recurring_interval: "month",
  recurring_price: 600,
  recurring_tax: 100,
  start_at: "2026-06-01",
  subscription_id: "sub_ada",
  subscription_status: "active",
} satisfies Partial<ListingAttendeeRow>;

/** Each merge decision, and the errors it gets. */
const DECISIONS = [
  {
    choice: copies,
    errors: [],
    item: item("active", null),
    name: "lets a live booking move to the target",
  },
  {
    choice: keeps,
    errors: [LIVE_ERROR],
    item: item("active", ""),
    name: "refuses to keep the target over a live source booking",
  },
  {
    choice: copies,
    errors: [LIVE_ERROR],
    item: item("", "past_due"),
    name: "refuses to copy the source over a live target booking",
  },
];

describe("subscription rows in an attendee merge", () => {
  it("a copied booking keeps its booking columns and its whole plan", () => {
    expect(copiedBookingColumns(bookingRow(COPIED))).toEqual(
      camelCaseKeys(COPIED),
    );
  });

  it("a copied booking leaves out a column that only a read computes", () => {
    const tokenRow = { ...bookingRow(COPIED), email_owed: 1 };
    expect(copiedBookingColumns(tokenRow)).toEqual(camelCaseKeys(COPIED));
  });

  for (const decision of DECISIONS) {
    it(decision.name, () => {
      expect(
        droppedSubscriptionErrors([decision.item], decision.choice),
      ).toEqual(decision.errors);
    });
  }

  it("lets a merge throw away a booking whose subscription ended", () => {
    expect(
      droppedSubscriptionErrors(
        [item("active", "canceled"), item("canceled", "trialing")],
        (merged) => merged.sourceBooking.subscription_status === "active",
      ),
    ).toEqual([]);
  });
});
