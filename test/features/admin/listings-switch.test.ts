// test-groups: run-alone

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { queryAll, withTransaction } from "#db/client.ts";
import { holidays } from "#db/holidays.ts";
import { moveUndatedBookingsToDayTx } from "#db/listings/daily-switch.ts";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import {
  planListingTypeSwitch,
  probeAssignDates,
  type SwitchStep,
  wouldBeStartDates,
} from "#routes/admin/listings-switch.ts";
import { getBookableStartDates } from "#shared/dates.ts";
import { listingFormView } from "#templates/fields/listing.ts";
import {
  inputFor,
  storedInputFor,
} from "#test/shared/listings-actions/helpers.ts";
import { optionChosen } from "#test/specs/support/form-controls/reading.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { buildUpdateListingForm } from "#test-utils/db-helpers/listing-forms.ts";
import {
  allDays,
  bookableStartDates,
  createTestListing,
  dailySwitchForm,
  listingWithOneBooking,
  listingWithTwoUndatedBookings,
} from "#test-utils/db-helpers/listings.ts";
import {
  type TestFormValues,
  testFormParams,
} from "#test-utils/form-values.ts";
import { adminMultipartPost } from "#test-utils/session.ts";
import {
  selectedEntries,
  theWayToPost,
} from "#test-utils/test-browser/pressing.ts";
import type { ListingWithCount } from "#types";

/** Set a listing's stored capacity, so a test can seat a dated booking past
 * the cap the switch later judges against. */
const setCapacity = (listingId: number, max: number) =>
  queryAll(
    sql`UPDATE listings SET max_attendees = ${max} WHERE id = ${listingId}`,
  );

/** A stored daily listing open on every day, up to thirty days ahead. */
const dailyListing = (minimumDaysBefore: number) =>
  createTestListing({
    bookableDays: allDays,
    listingType: "daily",
    maximumDaysAfter: 30,
    minimumDaysBefore,
  });

/** The booking rows of one listing, with their day windows. */
const rawRows = async (
  listingId: number,
): Promise<{ start_at: string | null }[]> => {
  const { queryAll } = await import("#db/client.ts");
  return queryAll(
    sql`SELECT start_at FROM listing_attendees WHERE listing_id = ${listingId}`,
  );
};

/** The switch form values an organiser submits for `stored`: a two-day stay,
 * with the offered day under the assign field. */
const switchForm = (
  stored: ListingWithCount,
  extra: TestFormValues = {},
): ReturnType<typeof testFormParams> =>
  testFormParams(
    dailySwitchForm(stored, {
      assignUndatedTo: "",
      durationDays: "2",
      ...extra,
    }),
  );

/** A two-place listing holding one undated booking — the switch's subject. */
const hallWithOneUndatedBooking = (): Promise<ListingWithCount> =>
  listingWithOneBooking({ maxAttendees: 2, name: "Hall" }, { quantity: 1 });

/** The owner's plan for a switch form over the listing. */
const planSwitch = (
  listing: ListingWithCount,
  extra: TestFormValues = {},
): Promise<SwitchStep> =>
  planListingTypeSwitch(
    listing,
    switchForm(listing, extra),
    listingFormView("owner"),
  );

/** The plan for a save that names its day: the confirmed pick's step. */
const confirmedPickStep = (
  listing: ListingWithCount,
  day: string,
): Promise<SwitchStep> => planSwitch(listing, { assignUndatedTo: day });

/** Confirms a pick of the listing's first bookable day, and checks that the
 * plan moves `count` bookings to that day. */
const firstDayAssignStep = async (
  listing: ListingWithCount,
  count: number,
): Promise<{ day: string; step: Extract<SwitchStep, { kind: "assign" }> }> => {
  const [day] = await bookableStartDates(listing.id);
  const step = await confirmedPickStep(listing, day!);
  expect(step).toMatchObject({ kind: "assign", plan: { count, date: day } });
  if (step.kind !== "assign") throw new Error("The pick planned no move.");
  return { day: day!, step };
};

describeWithEnv("admin: the switch plan and its probe", { db: true }, () => {
  it("wouldBeStartDates falls back to the stored fields the submission omits", async () => {
    const stored = await dailyListing(2);
    // The input carries none of the calendar fields, so the stored row's
    // window and days stand in for everything the submission left out.
    const offered = await wouldBeStartDates(stored, inputFor({}));
    const fromStored = await bookableStartDates(stored.id);
    expect(offered).toEqual(fromStored);
  });

  it("wouldBeStartDates uses the submitted fields when it carries them", async () => {
    const stored = await dailyListing(0);
    const offered = await wouldBeStartDates(
      stored,
      await storedInputFor(stored.id, {
        bookableDays: ["Monday", "Tuesday"],
        customisableDays: false,
        durationDays: 1,
        maximumDaysAfter: 5,
        minimumDaysBefore: 0,
      }),
    );
    expect(offered.length).toBeGreaterThan(0);
    expect(offered).not.toEqual(await bookableStartDates(stored.id));
  });

  it("wouldBeStartDates keeps a submitted false or zero over the stored value", async () => {
    // The stored row lets the visitor choose the span, so its own start
    // dates take a one-day stay.
    const stored = {
      ...(await dailyListing(2)),
      customisableDays: true,
    };
    const submitted = {
      bookableDays: ["Monday", "Tuesday"],
      customisableDays: false,
      durationDays: 2,
      maximumDaysAfter: 0,
      minimumDaysBefore: 0,
    };
    // A two-day stay over Monday and Tuesday starts only on a Monday, and an
    // open-ended window from today reaches past the stored thirty days.
    const expected = getBookableStartDates(
      {
        ...stored,
        bookableDays: submitted.bookableDays,
        customisableDays: false,
        durationDays: 2,
        maximumDaysAfter: 0,
        minimumDaysBefore: 0,
      },
      await holidays.getAll(),
    );
    expect(
      await wouldBeStartDates(
        stored,
        await storedInputFor(stored.id, submitted),
      ),
    ).toEqual(expected);
  });

  it("wouldBeStartDates offers the days a submitted zero notice opens", async () => {
    // Today and the next days stay offered. The stored five-day notice would
    // hide them, so a submitted zero must win over it on every weekday.
    const stored = await dailyListing(5);
    const submitted = {
      bookableDays: allDays,
      customisableDays: false,
      durationDays: 1,
      maximumDaysAfter: 10,
      minimumDaysBefore: 0,
    };
    const offered = await wouldBeStartDates(
      stored,
      await storedInputFor(stored.id, submitted),
    );
    const withStoredNotice = getBookableStartDates(
      { ...stored, ...submitted, minimumDaysBefore: 5 },
      await holidays.getAll(),
    );
    expect(offered).toEqual(
      getBookableStartDates(
        { ...stored, ...submitted },
        await holidays.getAll(),
      ),
    );
    expect(offered.length).toBeGreaterThan(withStoredNotice.length);
  });

  it("the probe judges each offered date with the production per-day cap SQL", async () => {
    const listing = await listingWithOneBooking(
      { maxAttendees: 2 },
      { date: "2026-11-05", quantity: 2 },
    );
    const fits = await probeAssignDates(
      listing,
      await storedInputFor(listing.id, { listingType: "daily" }),
      ["2026-11-05", "2026-11-06"],
      1,
      1,
    );
    expect(fits).toEqual([false, true]);
  });

  it("the probe asks for the places the bookings hold, not their rows", async () => {
    const listing = await listingWithTwoUndatedBookings({ maxAttendees: 5 });
    const day = (await bookableStartDates(listing.id))[0]!;
    // One dated place occupies the day; the cap only widens while it is set.
    const { queryAll } = await import("#db/client.ts");
    await queryAll(
      sql`UPDATE listings SET max_attendees = 6 WHERE id = ${listing.id}`,
    );
    await bookAttendee(listing, {
      date: day,
      email: "z@example.com",
      name: "Z",
    });
    await queryAll(
      sql`UPDATE listings SET max_attendees = 5 WHERE id = ${listing.id}`,
    );
    // The two bookings hold five places against four free: asking for their
    // row count (2) would wrongly fit.
    const fits = await probeAssignDates(
      listing,
      await storedInputFor(listing.id, { listingType: "daily" }),
      [day],
      5,
      1,
    );
    expect(fits).toEqual([false]);
  });

  it("a probe write that fails for another reason propagates untouched", async () => {
    const listing = await createTestListing({ name: "Mine" });
    const taken = await createTestListing({ name: "Taken" });
    // The same blind slug index as the other listing: the probe's row write
    // violates the unique index, and the failure is no capacity verdict.
    const clash = await storedInputFor(listing.id, {
      slug: taken.slug,
      slugIndex: taken.slugIndex,
    });
    await expect(
      probeAssignDates(listing, clash, ["2026-11-05"], 1, 1),
    ).rejects.toThrow();
  });

  it("the plan reads none when the save touches no undated booking, and invalid when the form fails validation", async () => {
    const untouched = await createTestListing({ name: "Quiet hall" });
    const booked = await hallWithOneUndatedBooking();
    expect([
      (await planSwitch(untouched, { listingType: "standard" })).kind,
      (await planSwitch(booked, { listingType: "standard" })).kind,
      (await planSwitch(booked, { name: "" })).kind,
    ]).toEqual(["none", "none", "invalid"]);
  });

  it("an unconfirmed plan serves the page and names the missing pick", async () => {
    const listing = await hallWithOneUndatedBooking();
    const step = await planSwitch(listing);
    expect(step).toMatchObject({ kind: "page", status: 422 });
    if (step.kind !== "page") return;
    expect(step.error).toContain("Pick a date to move the bookings to.");
    expect(step.page.count).toBe(1);
    expect(step.page.dates.length).toBeGreaterThan(0);
  });

  it("the card and the plan count the bookings, not the places they hold", async () => {
    // Two bookings hold five places between them: the warning names the two.
    const listing = await listingWithTwoUndatedBookings();
    const { step } = await firstDayAssignStep(listing, 2);
    expect(step.page).toMatchObject({ count: 2, noneFits: false });
  });

  it("a pick outside the offered dates is refused with the pick error", async () => {
    const listing = await hallWithOneUndatedBooking();
    const step = await planSwitch(listing, { assignUndatedTo: "2020-01-01" });
    expect(step).toMatchObject({ kind: "page", status: 422 });
  });

  it("a listing with no bookable dates offers none and asks for none", async () => {
    const listing = await hallWithOneUndatedBooking();
    // The submission checks no bookable day, so the would-be calendar is
    // empty and there is no date to pick.
    const step = await planSwitch(listing, { bookableDays: [] });
    expect(step).toMatchObject({ kind: "page", status: 422 });
    if (step.kind !== "page") return;
    expect(step.page).toMatchObject({
      dates: [],
      noDates: true,
      noneFits: false,
    });
  });

  it("the card says no date fits only when every offered date is full", async () => {
    const listing = await hallWithOneUndatedBooking();
    // One offered day: tomorrow, for a one-day stay.
    const oneDay = { durationDays: "1", maximumDaysAfter: "1" };
    const open = await planSwitch(listing, oneDay);
    expect(open).toMatchObject({ kind: "page" });
    if (open.kind !== "page") return;
    expect(open.page.noneFits).toBe(false);
    const [day] = open.page.dates;

    await setCapacity(listing.id, 4);
    await bookAttendee(listing, {
      date: day!,
      email: "z@example.com",
      name: "Z",
      quantity: 2,
    });
    await setCapacity(listing.id, 2);

    const full = await planSwitch(listing, oneDay);
    expect(full).toMatchObject({
      kind: "page",
      page: { dates: [day], noneFits: true },
      status: 422,
    });
  });

  it("a full pick is refused with the places the bookings hold", async () => {
    const listing = await listingWithTwoUndatedBookings({ maxAttendees: 5 });
    const [day] = await bookableStartDates(listing.id);
    await setCapacity(listing.id, 6);
    await bookAttendee(listing, {
      date: day!,
      email: "z@example.com",
      name: "Z",
    });
    await setCapacity(listing.id, 5);

    const step = await confirmedPickStep(listing, day!);

    expect(step).toMatchObject({
      error: t("listings_table.switch_daily_undated_refused", {
        count: 5,
        date: day,
        name: listing.name,
      }),
      kind: "page",
      page: { noneFits: false },
      status: 409,
    });
  });

  it("serves the Edit tab with the assign card, pending switch values, and submitted groups", async () => {
    const listing = await hallWithOneUndatedBooking();
    const group = await createTestGroup({ name: "Chosen group" });

    const path = `/admin/listing/${listing.id}/edit`;
    const { response } = await adminMultipartPost(path, {
      ...buildUpdateListingForm(
        {
          bookableDays: allDays,
          customisableDays: true,
          dayPrices: { 1: 0, 3: 1750 },
          durationDays: 3,
          listingType: "daily",
          maxAttendees: 1,
        },
        listing,
      ),
      groupIds: String(group.id),
    });

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('name="assignUndatedTo"');
    expect(html).toContain(
      `checked name="groupIds" type="checkbox" value="${group.id}"`,
    );
    expect(html).toContain(
      `<a aria-current="page" class="active" href="/admin/listing/${listing.id}/edit">Edit</a>`,
    );
    expect(optionChosen(html, "listingType")).toBe("daily");
    const fields = selectedEntries(theWayToPost(html, path));
    expect(Object.fromEntries(fields)).toMatchObject({
      customisableDays: "1",
      dayPrice1: "0.00",
      dayPrice2: "",
      dayPrice3: "17.50",
      durationDays: "3",
      maxAttendees: "1",
    });
  });

  it("keeps the chosen day without a move when the group requires standard listings", async () => {
    const listing = await hallWithOneUndatedBooking();
    const group = await createTestGroup({ name: "Venues" });
    await createTestListing({ groupId: group.id, name: "Studio" });
    const [day] = await bookableStartDates(listing.id);

    const { response } = await adminMultipartPost(
      `/admin/listing/${listing.id}/edit`,
      dailySwitchForm(listing, {
        assignUndatedTo: day!,
        groupIds: String(group.id),
      }),
    );

    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain("already contains standard listings");
    expect(optionChosen(html, "assignUndatedTo")).toBe(day);
    expect(await rawRows(listing.id)).toEqual([{ start_at: null }]);
  });

  it("a confirmed pick carries the move into the save", async () => {
    const listing = await hallWithOneUndatedBooking();
    const { day, step } = await firstDayAssignStep(listing, 1);
    await withTransaction(async (tx) => {
      const moved = await moveUndatedBookingsToDayTx(
        tx,
        listing.id,
        listing.name,
        step.plan.date,
        1,
      );
      expect(moved).toBe(1);
    });
    const rows = await rawRows(listing.id);
    expect(rows[0]!.start_at).toContain(day);
  });
});
