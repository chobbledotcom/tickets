/**
 * Shared admin attendee-page helpers for Cucumber stories: finding bookings on
 * a listing's attendees page, opening attendee tabs, reading normalized page
 * text or ticket tokens, and editing an attendee through the real Edit tab.
 */

import {
  keepsWhatTheOrganiserSaw,
  openAdminPage,
} from "#test/specs/support/browser.ts";
import { fillInAndSend } from "#test/specs/support/form-controls.ts";
import { listingIdNamed } from "#test/specs/support/listings.ts";
import {
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** Every booking id shown on a listing's attendees page. */
export const bookingIdsOnListing = async (
  world: TicketsWorld,
  listingName: string,
): Promise<number[]> => {
  const browser = await openAdminPage(
    world,
    `/admin/listing/${listingIdNamed(world, listingName)}/attendees`,
  );
  return [
    ...new Set(
      [...browser.currentHtml.matchAll(/\/admin\/attendees\/(\d+)/g)].map(
        (match) => Number(match[1]),
      ),
    ),
  ];
};

/** Find the first booking id shown on a listing's attendees page. */
export const bookingIdOnListing = async (
  world: TicketsWorld,
  listingName: string,
): Promise<number> =>
  requiredWorldValue(
    (await bookingIdsOnListing(world, listingName))[0],
    "the booking in the list",
  );

/** Open an attendee's admin page or one of its tabs (`"/edit"`, etc.). */
export const openAttendeePage = (
  world: TicketsWorld,
  attendeeId: number,
  tab = "",
): Promise<TestBrowser> =>
  openAdminPage(world, `/admin/attendees/${attendeeId}${tab}`);

/** Collapse whitespace in a served page's visible text. */
export const normalisedText = (browser: TestBrowser): string =>
  browser.pageText.replace(/\s+/g, " ");

const readAttendeePage =
  (read: (browser: TestBrowser, attendeeId: number) => string) =>
  async (world: TicketsWorld, attendeeId: number): Promise<string> =>
    read(await openAttendeePage(world, attendeeId), attendeeId);

/** Normalized plain text of a booking's overview page. */
export const normalisedBookingPage = readAttendeePage((browser) =>
  normalisedText(browser),
);

/** Read a booking's ticket token from the public ticket link on its admin page. */
export const ticketTokenOfBooking = readAttendeePage((browser, attendeeId) =>
  requiredWorldValue(
    browser.currentHtml.match(/\/t\/([^"/?#<]+)/)?.[1],
    `ticket token for booking ${attendeeId}`,
  ),
);

/** Open one booking's Edit tab, submit changes built from the served HTML, and
 * keep what the organiser was told. */
export const editAttendeeForm = async (
  world: TicketsWorld,
  attendeeId: number,
  build: (browser: TestBrowser) => {
    ticked?: Record<string, string[]>;
    values: Record<string, string>;
  },
): Promise<void> => {
  const browser = await openAttendeePage(world, attendeeId, "/edit");
  const { ticked, values } = build(browser);
  await fillInAndSend(browser, values, "Save Customer", ticked);
  keepsWhatTheOrganiserSaw(world, browser);
};
