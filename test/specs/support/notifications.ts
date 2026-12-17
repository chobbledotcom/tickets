/**
 * The set-up and reads the unsent-notification stories share: bookings whose
 * sends never got accepted, the notice each booking carries, and the list
 * rows and merge sections those notices belong to.
 */

import { assert } from "@std/assert";
import { execute } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { t } from "#i18n";
import { requireValue } from "#shared/required-value.ts";
import { personBookedOnListing } from "#test/specs/support/booked-person.ts";
import { requireGroup } from "#test/specs/support/browser.ts";
import { rowsOnList } from "#test/specs/support/form-controls/reading.ts";
import { listingNamed } from "#test/specs/support/listings.ts";
import {
  type ActOnOneThing,
  type ActOnTheStory,
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { setPendingNotificationFlags } from "#test-utils/db-helpers/attendees.ts";

/** One person's booking on a listing, with the sends it still owes: 1 says
 * the send never got accepted, 0 says it went out or nothing was owed. The
 * booking goes through the site's own create, so the flags are the only
 * thing the story sets by hand. */
/** Somebody whose booking still owes the sends a merge story reads. */
type OwesTheSends = (
  world: TicketsWorld,
  who: string,
  listing: string,
  email: number,
  webhooks: number,
) => Promise<void>;

export const personWithTicketOwing: OwesTheSends = async (
  world,
  who,
  listing,
  email,
  webhooks,
) => {
  const { attendee } = await personBookedOnListing(world, who, listing);
  await setPendingNotificationFlags(attendee.id, email, webhooks);
};

/** A listing a story named stops collecting an email, so a booking on it
 * owes no email any more. The contact-fields setting has its own story; this
 * only sets the fact the notice rule reads. */
export const listingStopsCollectingAnEmail: ActOnOneThing = async (
  world,
  listing,
) => {
  await execute(
    sql`UPDATE listings SET fields = 'phone' WHERE id = ${listingNamed(world, listing).id}`,
  );
};

/** The pair the merge story set up owes different sends: the booking kept
 * owes an email, the duplicate owes its webhooks. So each side of the merge
 * screen has its own notice to show. */
export const pairOwesDifferentSends: ActOnTheStory = async (world) => {
  await setPendingNotificationFlags(
    requiredWorldValue(world.attendeeId, "the booking being kept"),
    1,
    0,
  );
  await setPendingNotificationFlags(
    requiredWorldValue(world.duplicateId, "the duplicate booking"),
    0,
    1,
  );
};

/** The admin page a notification story last opened. A story that reads it
 * without having opened one is a broken story, not an empty page. */
export const pageSeen = (world: TicketsWorld): string =>
  requiredWorldValue(world.notificationsPage, "the page the story opened");

/** One attendee's row on the attendee list, found by the name that links
 * into their own page, so a notice reads beside the booking it belongs to
 * and never beside a neighbour's. */
export const attendeeRowOnList = (
  html: string,
  who: string,
): { row: string; wayIn: string } => {
  const found = requireValue(
    rowsOnList(html, /\/admin\/attendees\/(\d+)$/).find(
      ({ name }) => name === who,
    ),
    `The attendee list holds nobody called "${who}"`,
  );
  return { row: found.row, wayIn: found.wayIn };
};

/** The attendee-list link the dashboard count carries, read off the rendered
 * count so the story follows what the page really offers. */
export const countLinkOnDashboard = (html: string): string =>
  requireGroup(
    html.match(
      /<a href="([^"]+)">[^<]*emails or webhooks that were not sent<\/a>/,
    ),
    "The dashboard count carries no link to the attendee list",
  );

/** The two sections of the merge screen, so a notice reads beside the
 * booking it belongs to: the kept booking's section ends where the
 * duplicate's preview begins. */
export const mergeSections = (
  html: string,
): { kept: string; duplicate: string } => {
  const at = html.indexOf(t("admin.attendees.merge_preview"));
  assert(at !== -1, "The merge screen shows no merge preview");
  return { duplicate: html.slice(at), kept: html.slice(0, at) };
};
