/**
 * Changes an organiser makes to a listing after people have already booked,
 * driven through the listing's own edit page.
 */

import { assertArrayIncludes } from "@std/assert";
import { DAY_NAMES } from "#shared/dates/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import { tickedCheckboxes } from "#test/specs/support/form-controls/reading.ts";
import { setBoxOnListing } from "#test/specs/support/listings.ts";

import type { ChangeOneThing } from "#test/specs/support/world.ts";

/** The name of the weekday a date falls on, in the words the site uses. */
export const weekdayOf = (day: string): string =>
  // DAY_NAMES runs Sunday first, the same order a date reports its weekday in.
  requireValue(
    DAY_NAMES[new Date(`${day}T00:00:00Z`).getUTCDay()],
    `Not a day: ${day}`,
  );

/** The organiser stops opening a listing on one day of the week, by unticking
 * that day on the listing's own edit form. The days that stay ticked are read
 * off the served page, so a page that stops offering them fails the story. */
export const stopOpeningOn: ChangeOneThing<string> = async (
  world,
  name,
  weekday,
) => {
  await setBoxOnListing(world, name, "bookableDays", (served) => {
    // Only days carried by a real, usable checkbox count: a day rendered as a
    // fixed hidden box is one nobody could untick, so the story must fail
    // rather than post an edit no organiser could make.
    const ticked = tickedCheckboxes(served, "bookableDays");
    assertArrayIncludes(ticked, [weekday]);
    return ticked.filter((day) => day !== weekday);
  });
};
