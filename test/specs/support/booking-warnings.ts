/**
 * Support helpers for attendee booking warnings: changing quantities, deleting
 * hidden answers through the rendered confirmation page, adding a missing
 * child listing, and reading the booking page or attendees list summary.
 */

import {
  bookingIdOnListing,
  editAttendeeForm,
  normalisedBookingPage,
  normalisedText,
  openAttendeePage,
} from "#test/specs/support/attendee-pages.ts";
import {
  keepsWhatTheOrganiserSaw,
  openAdminPage,
} from "#test/specs/support/browser.ts";
import { lineIndexOnPage } from "#test/specs/support/e2e-actions.ts";
import { fillInAndSend } from "#test/specs/support/form-controls.ts";
import { listingIdNamed } from "#test/specs/support/listings.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";

/** Change one listing's quantity on a booking through the real Edit tab. */
export const setBookingPlaces = (
  world: TicketsWorld,
  attendeeId: number,
  listingName: string,
  places: number,
): Promise<void> =>
  editAttendeeForm(world, attendeeId, (browser) => ({
    values: {
      [`qty${lineIndexOnPage(browser, listingIdNamed(world, listingName))}`]:
        String(places),
    },
  }));

/** Change one listing's quantity on the newest booking of that listing. */
export const setListingBookingPlaces = async (
  world: TicketsWorld,
  listingName: string,
  places: number,
): Promise<void> =>
  setBookingPlaces(
    world,
    await bookingIdOnListing(world, listingName),
    listingName,
    places,
  );

/** Open the hidden-answers delete page from the warning link on the booking
 * page, type `typed` into the confirmation box, and submit it. */
export const deleteHiddenAnswersFor = async (
  world: TicketsWorld,
  listingName: string,
  typed: string,
): Promise<void> => {
  const browser = await openAttendeePage(
    world,
    await bookingIdOnListing(world, listingName),
  );
  await browser.clickLink("Delete these answers");
  await fillInAndSend(browser, { confirmIdentifier: typed }, "Delete answers");
  keepsWhatTheOrganiserSaw(world, browser);
};

/** Normalized text of the global attendees list page. */
export const normalisedAttendeesList = async (
  world: TicketsWorld,
): Promise<string> =>
  normalisedText(await openAdminPage(world, "/admin/attendees"));

/** Normalized text of a named person's booking overview page. */
export const namedBookingPage = (
  world: TicketsWorld,
  who: string,
): Promise<string> =>
  normalisedBookingPage(
    world,
    world.things.require("record", `${who} booking`),
  );
