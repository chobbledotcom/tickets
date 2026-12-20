import { expect } from "@std/expect";
import { attendeesApi } from "#db/attendees/api.ts";
import { queryAll } from "#db/client.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import {
  adminBrowser,
  keepsWhatTheOrganiserSaw,
  openAdminPage,
  savesServedForm,
  scenarioBrowser,
} from "#test/specs/support/browser.ts";
import { expectInlineError } from "#test/specs/support/flash.ts";
import { optionsOffered } from "#test/specs/support/form-controls/reading.ts";
import { expectCanReallySend } from "#test/specs/support/form-controls/rules.ts";
import {
  listingIdNamed,
  listingNamed,
  organiserSavesListing,
} from "#test/specs/support/listings.ts";
import { visitorBooks } from "#test/specs/support/public-booking.ts";
import { dayFromToday, guest } from "#test/specs/support/stays.ts";
import {
  type TicketsWorld,
  whatWasKeptFor,
} from "#test/specs/support/world.ts";
import { Then, When } from "#test-utils/cucumber.ts";

const whatWasTold = whatWasKeptFor("told");
const dayKept = whatWasKeptFor("day");
const countKept = whatWasKeptFor("record");

/** Every booking row of one listing, with its day window. Read directly: the
 * story's claim is about the rows, not a page. */
const bookingRows = (
  listingId: number,
): Promise<{ start_at: string | null }[]> =>
  queryAll<{ start_at: string | null }>(
    sql`SELECT start_at FROM listing_attendees WHERE listing_id = ${listingId}`,
  );

/** The undated booking rows of one listing — the ones a switch has to give a
 * day. */
const undatedRowCount = (rows: { start_at: string | null }[]): number =>
  rows.filter((row) => row.start_at === null).length;

/** The switch save itself can carry a new room figure, so the same journey
 * covers a listing whose room is changing as it switches. */
export const saveSwitchWithRoom = async (
  world: TicketsWorld,
  name: string,
  placesADay: number | null,
): Promise<void> => {
  const id = listingIdNamed(world, name);
  const before = await bookingRows(id);
  world.things.remember("record", `${name} rows before switch`, before.length);
  world.things.remember(
    "record",
    `${name} undated before switch`,
    undatedRowCount(before),
  );
  const browser = await adminBrowser(world);
  await browser.visit(`/admin/listing/${id}/edit`);
  await savesServedForm(browser, (served) => {
    const fills: Record<string, string> = { listingType: "daily" };
    if (placesADay !== null) fills.maxAttendees = String(placesADay);
    expectCanReallySend(served, fills);
    return fills;
  });
  keepsWhatTheOrganiserSaw(world, browser);
};

When(
  "the organiser gives the bookings the first day offered",
  async function (this: TicketsWorld): Promise<void> {
    await giveBookingsADay(this);
  },
);

const giveBookingsADay = async (
  world: TicketsWorld,
  wanted?: string,
): Promise<void> => {
  const browser = scenarioBrowser(world);
  // The save must carry a day the page itself offered: a date that is not
  // among the select's options is one the organiser could never pick.
  const selected = browser.selectForm("Save Changes", ["assignUndatedTo"]);
  const offered = optionsOffered(selected.form, "assignUndatedTo").filter(
    (value) => value !== "",
  );
  const day = wanted ?? offered[0];
  if (day === undefined) throw new Error("The page offered no booking day");
  const nextDay =
    offered[offered.indexOf(day) + 1] ??
    offered.find((candidate) => candidate !== day);
  expect(offered).toContain(day);
  const values = { assignUndatedTo: day };
  expectCanReallySend(selected.form, values);
  await browser.sendSelectedForm(selected, values);
  keepsWhatTheOrganiserSaw(world, browser);
  world.things.remember("day", "the day the bookings were given", day);
  if (nextDay !== undefined) {
    world.things.remember("day", "the next day offered", nextDay);
  }
};

When(
  "the organiser gives the bookings the day the stay holds",
  async function (this: TicketsWorld): Promise<void> {
    await giveBookingsADay(this, dayFromToday(this, 10));
  },
);

When(
  "the organiser goes back to the {word}'s page without giving a day",
  async function (this: TicketsWorld, name: string): Promise<void> {
    await openAdminPage(this, `/admin/listing/${listingIdNamed(this, name)}`);
  },
);

Then(
  "the organiser is asked to give the {int} bookings a day",
  function (this: TicketsWorld, count: number): void {
    expect(scenarioBrowser(this).answered).toBe(200);
    expect(whatWasTold(this, "the organiser")).toContain(
      t("listings_table.switch_daily_undated_heading", { count }),
    );
  },
);

Then(
  "the organiser is told the {word} has no room for the bookings that day",
  function (this: TicketsWorld, name: string): void {
    expectInlineError(
      scenarioBrowser(this),
      t("listings_table.switch_daily_undated_refused", {
        count: 1,
        date: dayFromToday(this, 10),
        name,
      }),
      409,
    );
  },
);

Then(
  "the page says no date has room for all {int} bookings",
  function (this: TicketsWorld, count: number): void {
    expect(scenarioBrowser(this).answered).toBe(200);
    expect(whatWasTold(this, "the organiser")).toContain(
      t("listings_table.switch_daily_undated_none_fits", { count }),
    );
  },
);

Then(
  "the {word} is booked by the day",
  async function (this: TicketsWorld, name: string): Promise<void> {
    const id = listingIdNamed(this, name);
    const listing = (await getListingWithCount(id))!;
    expect(listing.listingType).toBe("daily");
    const rows = await bookingRows(id);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.start_at).not.toBeNull();
    const day = dayKept(this, "the day the bookings were given");
    expect(whatWasTold(this, "the organiser")).toContain(
      t("listings_table.listing_updated", {
        warning: t("listings_table.switch_daily_undated_given_suffix", {
          count: rows.length,
          date: day,
        }),
      }),
    );
  },
);

Then(
  "the {word} is still not booked by the day",
  async function (this: TicketsWorld, name: string): Promise<void> {
    const listing = (await getListingWithCount(listingIdNamed(this, name)))!;
    expect(listing.listingType).toBe("standard");
  },
);

Then(
  "the {word}'s bookings still have no day",
  async function (this: TicketsWorld, name: string): Promise<void> {
    const rows = await bookingRows(listingIdNamed(this, name));
    expect(rows).toHaveLength(countKept(this, `${name} rows before switch`));
    expect(undatedRowCount(rows)).toBe(
      countKept(this, `${name} undated before switch`),
    );
  },
);

Then(
  "no {word} place can be booked for that day",
  async function (this: TicketsWorld, name: string): Promise<void> {
    const id = listingIdNamed(this, name);
    const day = dayKept(this, "the day the bookings were given");
    const nextDay = dayKept(this, "the next day offered");
    expect(await attendeesApi.hasAvailableSpots(id, 1, day, 1)).toBe(false);
    expect(await attendeesApi.hasAvailableSpots(id, 1, nextDay, 1)).toBe(true);
  },
);

/** The other journeys' steps that reach back into the listing's own form. */
When(
  "the organiser makes the {word} an ordinary listing again, with room for {int} places",
  async function (
    this: TicketsWorld,
    name: string,
    places: number,
  ): Promise<void> {
    await organiserSavesListing(this, name, (served) => {
      const fills = { listingType: "standard", maxAttendees: String(places) };
      expectCanReallySend(served, fills);
      return fills;
    });
  },
);

When(
  "the organiser puts the {word} on the day calendar, with room for {int} place(s) a day",
  async function (
    this: TicketsWorld,
    name: string,
    placesADay: number,
  ): Promise<void> {
    await saveSwitchWithRoom(this, name, placesADay);
  },
);

When(
  "another customer books a {word} place",
  async function (this: TicketsWorld, name: string): Promise<void> {
    await visitorBooks(this, listingNamed(this, name), guest(3));
  },
);
