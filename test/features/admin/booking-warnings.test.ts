import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeesApi } from "#db/attendees/api.ts";
import type { ParsedAttendeeForm } from "#features/admin/attendee-form-model.ts";
import {
  buildCreateForm,
  type PackagePath,
} from "#features/admin/attendee-page-data.ts";
import { bookingWarningsPart } from "#features/admin/booking-warnings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import type { ListingWithCount } from "#types";

/** Book places on one listing through the same atomic create the ticket page
 * uses, so the capacity checks in the warnings read real stored rows. */
const bookPlaces = async (
  listingId: number,
  bookings: readonly { date: string; quantity: number }[],
): Promise<void> => {
  const result = await attendeesApi.createAttendeeAtomic({
    bookings: bookings.map((booking) => ({ ...booking, listingId })),
    email: "seeded-bookings@example.com",
    name: "Seeded booking",
  });
  expect(result.success).toBe(true);
};

/** The warnings the manual form shows for a booking that takes one place on
 * the first listing, over the shared start date and day count. `paths` adds
 * package paths; `edit` adjusts the parsed form for the cases the arguments
 * cannot express. */
const warningsForBooking = async (
  listings: readonly ListingWithCount[],
  opts: {
    dayCount?: number;
    edit?: (parsed: ParsedAttendeeForm) => void;
    paths?: PackagePath[];
    startDate?: string;
  } = {},
) => {
  const parsed = buildCreateForm(
    listings.map(testListingWithCount),
    opts.paths ?? [],
    new Map([[listings[0]!.id, 1]]),
    opts.startDate ?? "",
  );
  if (opts.dayCount !== undefined) parsed.dayCount = opts.dayCount;
  opts.edit?.(parsed);
  return readTestPart(bookingWarningsPart(parsed, undefined));
};

describeWithEnv("booking warnings", { db: true }, () => {
  it("sums standalone and package quantities into one capacity warning", async () => {
    const listing = await createTestListing({
      maxAttendees: 2,
      name: "Shared capacity",
    });
    const paths: PackagePath[] = [
      {
        groupId: 42,
        memberListingIds: [listing.id],
        memberPrices: new Map(),
        packageName: "Capacity package",
      },
    ];

    const warnings = await warningsForBooking([listing], {
      edit: (parsed) => {
        parsed.lines.find((line) => line.packageGroupId === 42)!.quantity = 2;
      },
      paths,
    });

    const warning =
      "Shared capacity is overbooked — there isn't capacity for 3 on these dates.";
    expect(warnings.top).toEqual([warning]);
    expect(warnings.byListing).toEqual(new Map([[listing.id, [warning]]]));
  });

  it("warns when a daily booking spans more days than its duration allows", async () => {
    const listing = await createDailyTestListing({
      durationDays: 1,
      name: "Long weekend",
    });

    const warnings = await warningsForBooking([listing], {
      dayCount: 2,
      startDate: "2026-07-01",
    });

    expect(warnings.top).toEqual([
      "Long weekend is designed for up to 1 day, but the order spans 2.",
    ]);
    expect(warnings.byListing).toEqual(
      new Map([
        [
          listing.id,
          ["Long weekend is designed for up to 1 day, but the order spans 2."],
        ],
      ]),
    );
  });

  it("stays quiet when a daily booking fits its duration", async () => {
    const listing = await createDailyTestListing({
      durationDays: 3,
      name: "Week pass",
    });

    const warnings = await warningsForBooking([listing], {
      dayCount: 2,
      startDate: "2026-07-01",
    });

    expect(warnings.top).toEqual([]);
  });

  it("never warns about a standard listing's day span", async () => {
    const listing = await createTestListing({
      durationDays: 1,
      name: "Standard entry",
    });

    const warnings = await warningsForBooking([listing], {
      dayCount: 2,
      startDate: "2026-07-01",
    });

    expect(warnings.top).toEqual([]);
  });

  it("judges a daily booking against its own booked day", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 2,
      name: "Two a day",
    });
    await bookPlaces(listing.id, [{ date: "2026-07-01", quantity: 2 }]);

    const warnings = await warningsForBooking([listing], {
      startDate: "2026-07-02",
    });

    expect(warnings.top).toEqual([]);
  });

  it("spans a daily booking's whole range when checking capacity", async () => {
    const listing = await createDailyTestListing({
      durationDays: 5,
      maxAttendees: 1,
      name: "One a day",
    });
    await bookPlaces(listing.id, [{ date: "2026-07-02", quantity: 1 }]);

    const warnings = await warningsForBooking([listing], {
      dayCount: 2,
      startDate: "2026-07-01",
    });

    expect(warnings.top).toEqual([
      "One a day is overbooked — there isn't capacity for 1 on these dates.",
    ]);
  });

  it("skips daily duration and capacity warnings when dayCount is invalid", async () => {
    const listing = await createDailyTestListing({
      durationDays: 1,
      maxAttendees: 1,
      name: "Invalid span",
    });
    await bookPlaces(listing.id, [{ date: "2026-07-01", quantity: 1 }]);

    const warnings = await warningsForBooking([listing], {
      edit: (parsed) => {
        // single-assignment-ignore: Test fixture mutates parsed dayCount to null.
        parsed.dayCount = null;
      },
      startDate: "2026-07-01",
    });

    expect(warnings.top).toEqual([]);
  });

  it("counts one booked line once when checking capacity", async () => {
    const listing = await createTestListing({
      maxAttendees: 1,
      name: "Single place",
    });

    const warnings = await warningsForBooking([listing]);

    expect(warnings.top).toEqual([]);
  });
});
