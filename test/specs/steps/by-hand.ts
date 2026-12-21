import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { t } from "#i18n";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import {
  downloadAttendeeList,
  organiserAddsBooking,
} from "#test/specs/support/by-hand.ts";
import { expectInlineError } from "#test/specs/support/flash.ts";
import {
  dayFromToday,
  guest,
  newestStayOn,
  staysOn,
} from "#test/specs/support/stays.ts";
import {
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { Then, When } from "#test-utils/cucumber.ts";

/** The list the organiser downloaded, as the file's own text. */
const downloadedList = (world: TicketsWorld): string =>
  requiredWorldValue(world.firstBody, "the downloaded list");

/** The date column a story expects for a stay, written out from its first and
 * last day. Built here rather than by the code that writes the file, so a
 * change to how the file words a range fails the story. */
const columnFor = (world: TicketsWorld, from: number, to: number): string =>
  `${dayFromToday(world, from)} to ${dayFromToday(world, to)}`;

When(
  "the organiser adds a {word} booking starting in {int} days",
  async function (
    this: TicketsWorld,
    name: string,
    startsIn: number,
  ): Promise<void> {
    const before = (await staysOn(this, name)).length;
    this.stayStartsOn = dayFromToday(this, startsIn);
    await organiserAddsBooking(this, name, {
      ...guest(6),
      day: this.stayStartsOn,
    });
    const booked = await staysOn(this, name);
    this.bookingWasTaken = booked.length > before;
    if (this.bookingWasTaken) this.attendeeId = await newestStayOn(this, name);
  },
);

Then(
  "the organiser is told the days have no room",
  function (this: TicketsWorld): void {
    expect(this.bookingWasTaken).toBe(false);
    // It has to be refused for want of room: any other failure would otherwise
    // count as the days being held.
    expectInlineError(scenarioBrowser(this), t("error.not_enough_spots"), 409);
  },
);

Then(
  "no new {word} booking was added",
  async function (this: TicketsWorld, name: string): Promise<void> {
    // The one stay the customer made, and nothing the refused attempt left
    // behind.
    expect((await staysOn(this, name)).length).toBe(1);
  },
);

When(
  "the organiser downloads the {word} list",
  async function (this: TicketsWorld, name: string): Promise<void> {
    this.firstBody = await downloadAttendeeList(this, name);
  },
);

Then(
  "the list shows that stay running from day {int} to day {int}",
  function (this: TicketsWorld, from: number, to: number): void {
    assertStringIncludes(downloadedList(this), columnFor(this, from, to));
  },
);

Then(
  "the list never shows the stay running to day {int}",
  function (this: TicketsWorld, to: number): void {
    // The longest stay the listing allows must not appear in place of the days
    // the customer actually chose.
    assert(!downloadedList(this).includes(columnFor(this, 10, to)));
  },
);

Then(
  "the list shows that booking on day {int} alone",
  function (this: TicketsWorld, day: number): void {
    const list = downloadedList(this);
    assertStringIncludes(list, dayFromToday(this, day));
    // A single day is never written as a range.
    assert(!list.includes(" to "));
  },
);
