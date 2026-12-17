/**
 * The organiser adds a customer through the standalone Add new customer form.
 * The journey uses the form and the customer record it leaves behind for the
 * guide video's evidence.
 */

import { assertStringIncludes } from "@std/assert";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  openAdminPage,
  requireGroup,
  withAdminPage,
} from "#test/specs/support/browser.ts";
import { rosterPath } from "#test/specs/support/by-hand.ts";
import { sessionCookie } from "#test/specs/support/evidence.ts";
import { listingNamed } from "#test/specs/support/listings.ts";
import type { StoryJourney, TicketsWorld } from "#test/specs/support/world.ts";
import { attendeeLineIndex } from "#test-utils/assertions.ts";

/** Add the customer through the form the dashboard's Add Customer link opens. */
export const addCustomerByHand: StoryJourney<
  [customer: string, listingName: string],
  void
> = async (world, customer, listingName) => {
  const listing = listingNamed(world, listingName);
  await withAdminPage(world, "/admin/attendees/new", async (browser) => {
    const index = requireValue(
      attendeeLineIndex(browser.currentHtml, listing.id),
      `The new customer form does not offer ${listingName}`,
    );
    leaveEvidencePage(
      world,
      ["attendee-form"],
      "/admin/attendees/new",
      sessionCookie(browser),
    );
    await browser.submitForm(
      {
        email: "alice@example.com",
        name: customer,
        [`qty${index}`]: "1",
      },
      "Create Customer",
    );
    const id = requireGroup(
      browser.currentUrl.match(/\/admin\/attendees\/(\d+)/),
      "The new customer did not open its record",
    );
    leaveEvidencePage(
      world,
      ["attendee-record"],
      `/admin/attendees/${id}/edit`,
      sessionCookie(browser),
    );
  });
};

/** The listing's attendee list names the customer. */
export const expectCustomerOnListing = async (
  world: TicketsWorld,
  listingName: string,
  customer: string,
): Promise<void> => {
  const browser = await openAdminPage(world, rosterPath(world, listingName));
  assertStringIncludes(browser.pageText, customer);
};
