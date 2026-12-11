/**
 * Checking people in at a group's door. The organiser works from the group's
 * scanner page: one door for every member listing of the group. Every scan
 * goes through that page — the page is opened first, and the code it carries
 * for the request is the one the page itself supplies, so a group scanner
 * page that stopped working would fail the story rather than being stepped
 * around. The door's own rule — check in every listing at once — lives on
 * the group's edit form, so turning it on goes through that real form.
 */

import { assertArrayIncludes } from "@std/assert";
import { t } from "#i18n";
import { openAdminPage } from "#test/specs/support/browser.ts";
import {
  type DoorPaths,
  offeredAt,
  rememberTicket,
  scanAt,
} from "#test/specs/support/door.ts";
import {
  checkboxValueOffered,
  tickedCheckboxes,
} from "#test/specs/support/form-controls/reading.ts";
import { sendOneBox } from "#test/specs/support/form-controls.ts";
import {
  listingIdNamed,
  rememberListing,
} from "#test/specs/support/listings.ts";
import {
  type ReadAboutOneThing,
  type TicketsWorld,
  whatWasKeptFor,
} from "#test/specs/support/world.ts";
import {
  createMultiBookingAttendee,
  createTestAttendeeDirect,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

/** The world's group doors, keyed by the name the story calls the group. */
const doorIdNamed = whatWasKeptFor("group_door");

/** One group door's own pages: its scanner, and the door it answers. */
const groupDoorPaths = (world: TicketsWorld, groupName: string): DoorPaths => {
  const id = doorIdNamed(world, groupName);
  return {
    page: `/admin/groups/${id}/scanner`,
    scan: `/admin/groups/${id}/scan`,
  };
};

/** The group's own edit page, where its door rule lives. */
const openGroupEditor = (world: TicketsWorld, groupName: string) =>
  openAdminPage(world, `/admin/groups/${doorIdNamed(world, groupName)}/edit`);

/** A fixture over the group's tiers: the world, the name the story calls the
 * thing being set up, and the tiers it covers. */
type TierStep = (
  world: TicketsWorld,
  name: string,
  tiers: string[],
) => Promise<void>;

/** Build a group with one scanner door and the member listings the story
 * calls its tiers. */
export const groupDoorWithTiers: TierStep = async (world, groupName, tiers) => {
  const group = await createTestGroup({ name: groupName });
  world.things.remember("group_door", groupName, group.id);
  const groupId = group.id;
  for (const tier of tiers) {
    rememberListing(
      world,
      tier,
      await createTestListing({ groupId, maxAttendees: 10, name: tier }),
    );
  }
};

/** Someone with a ticket for one tier of the group. */
export const personWithTierTicket = async (
  world: TicketsWorld,
  who: string,
  tier: string,
): Promise<void> => {
  const attendee = await createTestAttendeeDirect(
    listingIdNamed(world, tier),
    who,
    `${who.toLowerCase()}@example.com`,
  );
  rememberTicket(world, who, attendee.token);
};

/** Someone with one ticket that covers several of the group's tiers. */
export const personWithMultiTierTicket = async (
  world: TicketsWorld,
  who: string,
  tiers: string[],
): Promise<void> => {
  const attendee = await createMultiBookingAttendee(
    who,
    `${who.toLowerCase()}@example.com`,
    tiers.map((tier) => ({ listingId: listingIdNamed(world, tier) })),
  );
  rememberTicket(world, who, attendee.ticket_token);
};

/** The organiser holds a ticket up to a group's door and is told what to do
 * with the person in front of them, with whatever they decided about a
 * ticket the door queried. */
export const showTicketAtGroupDoor = scanAt(groupDoorPaths);

/** The whole group door page, for checks about what is not on it at all. */
export const groupDoorPageHtml: ReadAboutOneThing = async (world, groupName) =>
  (await openAdminPage(world, groupDoorPaths(world, groupName).page))
    .currentHtml;

/** The people the group's own scanner offers when the organiser looks someone
 * up by hand instead of reading their ticket. */
export const peopleOfferedAtGroupDoor = offeredAt(
  (world, groupName) =>
    `/admin/groups/${doorIdNamed(world, groupName)}/scan-search`,
);

/** Turn the group's own "check in every listing when scanning" box on,
 * through the very edit form the group's page renders. The page's other
 * ticks ride along untouched, the way a browser sends them. */
const EVERY_LISTING_BOX = "scanChecksInAllListings";

type TurnsOnGroupDoor = (
  world: TicketsWorld,
  groupName: string,
) => Promise<void>;

export const groupDoorChecksInAll: TurnsOnGroupDoor = async (
  world,
  groupName,
) =>
  sendOneBox(await openGroupEditor(world, groupName), EVERY_LISTING_BOX, true);

/** The group's own edit page keeps the box the organiser saved ticked
 * drawn ticked. A page that drew every box clear however it stood would
 * make every later save quietly turn the rule off. */
export const editPageKeepsEveryListingBoxTicked: ReadAboutOneThing<
  void
> = async (world, groupName) => {
  const browser = await openGroupEditor(world, groupName);
  const { form } = browser.selectForm(t("common.save_changes"), [
    EVERY_LISTING_BOX,
  ]);
  assertArrayIncludes(tickedCheckboxes(form, EVERY_LISTING_BOX), [
    checkboxValueOffered(form, EVERY_LISTING_BOX),
  ]);
};
