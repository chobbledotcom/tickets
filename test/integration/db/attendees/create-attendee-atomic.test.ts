import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import type {
  CreateAttendeeResult,
  ListingBooking,
} from "#db/attendee-types.ts";
import { createAttendeeAtomicImpl as createAttendeeAtomic } from "#db/attendees/create.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { getAttendeeRaw } from "#db/attendees/queries.ts";
import { dateToRange } from "#db/capacity.ts";
import { queryAll, requireOne } from "#db/client.ts";
import { getVisits, hashEmail } from "#db/contact-preferences.ts";
import { listingAggregates } from "#db/listings/aggregates.ts";
import { sql } from "#db/sql.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  expectNoAttendeesForListings,
  getAttendeesRaw,
} from "#test-utils/db-helpers/attendees.ts";
import {
  createPackageWithMember,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { expectWriteRefused } from "#test-utils/db-helpers/refused-booking.ts";
import type { TestListingOverrides } from "#test-utils/factories.ts";
import { postListingSale } from "#test-utils/ledger.ts";

/** Fetch raw start_at/end_at for a listing. */
const getRange = async (listingId: number) =>
  requireOne<{ start_at: string; end_at: string }>(
    sql`SELECT start_at, end_at FROM listing_attendees WHERE listing_id = ${listingId}`,
  );

/** Assert the cart succeeded with one attendee per `[listingId, quantity]` pair. */
const expectCartRows = async (
  result: CreateAttendeeResult,
  rows: [number, number][],
): Promise<void> => {
  expect(result.success).toBe(true);
  if (result.success) expect(result.attendees.length).toBe(rows.length);
  for (const [listingId, quantity] of rows) {
    expect((await getAttendeesRaw(listingId))[0]!.quantity).toBe(quantity);
  }
};

/** One dated cart line on `listing`, holding one place unless overridden. */
const datedLine = (
  listing: { id: number },
  date: string,
  overrides: Partial<ListingBooking> = {},
): ListingBooking => ({
  date,
  listingId: listing.id,
  quantity: 1,
  ...overrides,
});

const openDailyListing = (
  maxAttendees: number,
  overrides: TestListingOverrides = {},
) =>
  createDailyTestListing({ maxAttendees, maximumDaysAfter: 30, ...overrides });

/** Book one dated slot on a fresh daily listing and read back its start_at/end_at. */
const bookRange = async (slot: {
  date: string;
  durationDays: number;
  maxAttendees: number;
  maximumDaysAfter: number;
}): Promise<{ start_at: string; end_at: string }> => {
  const listing = await openDailyListing(slot.maxAttendees, {
    durationDays: slot.durationDays,
    maximumDaysAfter: slot.maximumDaysAfter,
  });
  await createAttendeeAtomic({
    bookings: [
      datedLine(listing, slot.date, { durationDays: slot.durationDays }),
    ],
    email: "range@example.com",
    name: "Range",
  });
  return getRange(listing.id);
};

/** A shared group capped at three places with two member listings. */
const cartPair = async (name: string, daily = false) => {
  const group = await createTestGroup({ maxAttendees: 3, name, slug: name });
  const create = daily ? createDailyTestListing : createTestListing;
  const e1 = await create({
    groupId: group.id,
    maxAttendees: 10,
    name: `${name}-a`,
  });
  const e2 = await create({
    groupId: group.id,
    maxAttendees: 10,
    name: `${name}-b`,
  });
  return { e1, e2 };
};

const setupBookedOutListing = async () => {
  const listing = await createTestListing({ maxAttendees: 1 });
  await listingAggregates.update(listing.id, {
    bookedQuantity: 1,
    ticketsCount: 0,
  });
  return listing;
};

const submitCart = (
  bookings: ListingBooking[],
  tag: string,
  extra: Partial<Parameters<typeof createAttendeeAtomic>[0]> = {},
) =>
  createAttendeeAtomic({
    bookings,
    email: `${tag}@example.com`,
    name: tag,
    ...extra,
  });

describeWithEnv("db > attendees > createAttendeeAtomic", { db: true }, () => {
  test("succeeds when capacity available", async () => {
    const listing = await createTestListing({
      maxAttendees: 5,
      thankYouUrl: "https://example.com",
    });
    const result = await submitCart(
      [{ listingId: listing.id, quantity: 2 }],
      "John",
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.attendees.length).toBe(1);
      expect(result.attendees[0]!.name).toBe("John");
    }
  });

  test("a package booking's package_group_id survives the attendee join selects", async () => {
    const { group, member: listing } = await createPackageWithMember("Pkg");
    const result = await submitCart(
      [{ listingId: listing.id, packageGroupId: group.id, quantity: 1 }],
      "Buyer",
    );
    expect(result.success).toBe(true);
    if (!result.success) return;

    // INNER join select (getAttendeesRaw) and LEFT join select (getAttendeeRaw).
    expect((await getAttendeesRaw(listing.id))[0]!.package_group_id).toBe(
      group.id,
    );
    expect(
      (await getAttendeeRaw(result.attendees[0]!.id))!.package_group_id,
    ).toBe(group.id);
  });

  test("records a contact visit for a real booking", async () => {
    const listing = await createTestListing({ maxAttendees: 5 });
    const result = await submitCart(
      [{ listingId: listing.id, quantity: 1 }],
      "visitor",
    );
    expect(result.success).toBe(true);
    expect(await getVisits(await hashEmail("visitor@example.com"))).toBe(1);
  });

  test("records NO visit for a no-quantity-only attendee", async () => {
    const listing = await createTestListing({ maxAttendees: 5 });
    const result = await submitCart(
      [{ listingId: listing.id, quantity: 0 }],
      "ghostonly",
      { allowOverbook: true, source: "admin" },
    );
    expect(result.success).toBe(true);
    expect(await getVisits(await hashEmail("ghostonly@example.com"))).toBe(0);
  });

  test("links single attendee record to multiple listings for group purchase", async () => {
    const listing1 = await createTestListing({ maxAttendees: 10 });
    const listing2 = await createTestListing({ maxAttendees: 10 });
    const result = await submitCart(
      [
        { listingId: listing1.id, quantity: 2 },
        { listingId: listing2.id, quantity: 3 },
      ],
      "multi",
    );
    expect(result.success).toBe(true);
    if (!result.success) return;

    expect(result.attendees.length).toBe(2);
    const attendeeId = result.attendees[0]!.id;
    expect(result.attendees[1]!.id).toBe(attendeeId);
    expect(await getAttendeesRaw(listing1.id)).toMatchObject([
      { id: attendeeId, quantity: 2 },
    ]);
    expect(await getAttendeesRaw(listing2.id)).toMatchObject([
      { id: attendeeId, quantity: 3 },
    ]);
  });

  test("fails when capacity exceeded", async () => {
    const listing = await createTestListing({
      maxAttendees: 1,
      thankYouUrl: "https://example.com",
    });
    await submitCart([{ listingId: listing.id }], "first");
    const refused = await expectWriteRefused(
      { listingId: listing.id, quantity: 1 },
      { email: "second@example.com", name: "Second" },
    );
    expect(refused.reason).toBe("capacity_exceeded");
  });

  test("fails with empty bookings", async () => {
    expect(await submitCart([], "nobody")).toMatchObject({
      reason: "capacity_exceeded",
      success: false,
    });
  });

  test("stores and returns price_paid when provided", async () => {
    const listing = await createTestListing({
      maxAttendees: 50,
      thankYouUrl: "https://example.com",
      unitPrice: 2500,
    });
    const result = await submitCart(
      [{ listingId: listing.id, pricePaid: 2500, quantity: 1 }],
      "pay",
      { paymentId: "pi_test_price" },
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.attendees[0]!.price_paid).toBe("2500");

    // price_paid is a ledger projection: mirror checkout-complete's sale leg.
    await postListingSale({
      attendeeId: result.attendees[0]!.id,
      gross: 2500,
      listingId: listing.id,
    });
    const attendees = await decryptAttendees(
      await getAttendeesRaw(listing.id),
      await getTestPrivateKey(),
    );
    expect(attendees[0]?.price_paid).toBe("2500");
  });

  test("stores end_at = start_at + duration days for daily multi-day bookings", async () => {
    const { start_at, end_at } = await bookRange({
      date: "2026-05-01",
      durationDays: 3,
      maxAttendees: 5,
      maximumDaysAfter: 30,
    });
    expect(start_at).toBe("2026-05-01T00:00:00Z");
    expect(end_at).toBe("2026-05-04T00:00:00.000Z");
  });

  test("year-boundary range stores end_at correctly", async () => {
    const { start_at, end_at } = await bookRange({
      date: "2026-12-30",
      durationDays: 7,
      maxAttendees: 2,
      maximumDaysAfter: 400,
    });
    expect(start_at).toBe("2026-12-30T00:00:00Z");
    expect(end_at).toBe("2027-01-06T00:00:00.000Z");
  });

  test("boundary: day-N end does not overlap another booking starting on day N", async () => {
    const listing = await openDailyListing(1);
    expect(
      (await submitCart([datedLine(listing, "2026-05-01")], "a")).success,
    ).toBe(true);
    expect(
      (await submitCart([datedLine(listing, "2026-05-02")], "b")).success,
    ).toBe(true);
  });

  test("atomic SQL rejects a multi-day booking spanning a full day (no preflight)", async () => {
    const listing = await openDailyListing(2, { durationDays: 3 });
    await submitCart(
      [datedLine(listing, "2026-05-02", { durationDays: 1, quantity: 2 })],
      "mid",
    );
    await expectWriteRefused(
      {
        date: "2026-05-01",
        durationDays: 3,
        listingId: listing.id,
        quantity: 1,
      },
      { email: "span@example.com", name: "Span" },
    );
  });

  test("atomic SQL uses editable booked quantity for date-less capacity", async () => {
    const listing = await setupBookedOutListing();
    await expectWriteRefused(
      { listingId: listing.id, quantity: 1 },
      { email: "manual-full@example.com", name: "Manual Full" },
    );
  });

  test("atomic SQL uses editable booked quantity for dated standard listings", async () => {
    const listing = await setupBookedOutListing();
    await expectWriteRefused(
      { date: "2026-05-01", listingId: listing.id, quantity: 1 },
      { email: "dated-standard-full@example.com", name: "Dated Standard Full" },
    );
  });

  test("concurrent at-capacity inserts: only one wins", async () => {
    const listing = await createTestListing({ maxAttendees: 1 });
    const [a, b] = await Promise.all(
      ["a", "b"].map((who) =>
        submitCart([{ listingId: listing.id, quantity: 1 }], who),
      ),
    );
    expect([a!.success, b!.success].filter(Boolean).length).toBe(1);
  });

  /** Create a 2-member package and race two whole-bundle inserts against it. */
  const racePackage = async (
    name: string,
    groupMax: number,
    memberMax: number,
  ) => {
    const group = await createTestGroup({
      isPackage: true,
      maxAttendees: groupMax,
      name,
    });
    const memberA = await createTestListing({
      groupId: group.id,
      maxAttendees: memberMax,
      name: `${name} A`,
    });
    const memberB = await createTestListing({
      groupId: group.id,
      maxAttendees: memberMax,
      name: `${name} B`,
    });
    const lines = [memberA, memberB].map((m) => ({
      listingId: m.id,
      packageGroupId: group.id,
      quantity: 1,
    }));
    const [a, b] = await Promise.all([
      submitCart(lines, "race-a"),
      submitCart(lines, "race-b"),
    ]);
    return { a, b, memberA, memberB };
  };

  test("concurrent last-bundle package inserts: one whole bundle wins, the loser writes NOTHING", async () => {
    const { a, b, memberA, memberB } = await racePackage("Race Kit", 0, 1);
    expect([a.success, b.success].filter(Boolean).length).toBe(1);
    for (const member of [memberA, memberB]) {
      const rows = await queryAll<{ quantity: number }>(
        sql`SELECT quantity FROM listing_attendees WHERE listing_id = ${member.id}`,
      );
      expect(rows).toEqual([{ quantity: 1 }]);
    }
  });

  test("concurrent last-spot package inserts against the GROUP pool: only one bundle fits", async () => {
    const { a, b } = await racePackage("Pool Race", 2, 10);
    expect([a.success, b.success].filter(Boolean).length).toBe(1);
  });

  test("rejects negative quantities (defensive guard at library boundary)", async () => {
    const listing = await createTestListing({ maxAttendees: 5 });
    await expectWriteRefused(
      { listingId: listing.id, quantity: -1 },
      { email: "neg@example.com", name: "Neg" },
    );
  });

  test("rejects duplicate (listing, date) rows in one cart", async () => {
    const listing = await openDailyListing(10);
    const dup = await submitCart(
      [datedLine(listing, "2026-05-01"), datedLine(listing, "2026-05-01")],
      "dup",
    );
    expect(dup.success).toBe(false);
    const ok = await submitCart(
      [datedLine(listing, "2026-05-01"), datedLine(listing, "2026-05-02")],
      "ok",
    );
    expect(ok.success).toBe(true);
    // Same (listing, date) under two different parents are distinct slots.
    const same = await submitCart(
      [
        datedLine(listing, "2026-05-01", { parentListingId: 10 }),
        datedLine(listing, "2026-05-01", { parentListingId: 20 }),
      ],
      "same",
    );
    expect(same.success).toBe(true);
  });

  test("intra-cart group cap rolls back the whole cart", async () => {
    const { e1, e2 } = await cartPair("cart-accum");
    const result = await submitCart(
      [
        { listingId: e1.id, quantity: 2 },
        { listingId: e2.id, quantity: 2 },
      ],
      "cart",
    );
    expect(result.success).toBe(false);
    await expectNoAttendeesForListings([e1.id, e2.id]);
  });

  test("intra-cart group cap: a cart that exactly fills the group across listings succeeds", async () => {
    const { e1, e2 } = await cartPair("cart-fill");
    const result = await submitCart(
      [
        { listingId: e1.id, quantity: 1 },
        { listingId: e2.id, quantity: 2 },
      ],
      "fill",
    );
    await expectCartRows(result, [
      [e1.id, 1],
      [e2.id, 2],
    ]);
  });

  test("intra-cart group cap is per-date for daily listings booked on the same day", async () => {
    const { e1, e2 } = await cartPair("cart-daily", true);
    const result = await submitCart(
      [
        { date: "2026-05-01", listingId: e1.id, quantity: 2 },
        { date: "2026-05-01", listingId: e2.id, quantity: 2 },
      ],
      "daily-cart",
    );
    expect(result.success).toBe(false);
    await expectNoAttendeesForListings([e1.id, e2.id]);
  });

  test("intra-cart daily group cap is independent across different dates", async () => {
    const { e1, e2 } = await cartPair("cart-daily-dates", true);
    const result = await submitCart(
      [
        { date: "2026-05-01", listingId: e1.id, quantity: 3 },
        { date: "2026-05-02", listingId: e2.id, quantity: 3 },
      ],
      "spread",
    );
    await expectCartRows(result, [
      [e1.id, 3],
      [e2.id, 3],
    ]);
  });

  test("dateToRange produces half-open [start, end) with 1-day default", () => {
    expect(dateToRange("2026-04-15")).toEqual({
      endAt: "2026-04-16T00:00:00.000Z",
      startAt: "2026-04-15T00:00:00Z",
    });
    expect(dateToRange("2026-04-15", 3)).toEqual({
      endAt: "2026-04-18T00:00:00.000Z",
      startAt: "2026-04-15T00:00:00Z",
    });
  });

  test("blocks overbooking by default but allows it when opted in", async () => {
    const listing = await createTestListing({ maxAttendees: 1 });
    const line = [{ listingId: listing.id, quantity: 1 }];
    expect((await submitCart(line, "Fill", { email: "" })).success).toBe(true);
    await expectWriteRefused(line[0]!, { email: "", name: "Blocked" });
    const over = await submitCart(line, "Over", {
      allowOverbook: true,
      email: "",
    });
    expect(over.success).toBe(true);
    expect((await getAttendeesRaw(listing.id)).length).toBe(2);
  });
});
