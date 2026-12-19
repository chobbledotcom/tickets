/** Direct tests for the group Attendees tab panel. */

import { beforeAll, describe, it } from "@std/testing/bdd";
import { GroupAttendeesPanel } from "#templates/admin/groups/attendees.tsx";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { shownLineBookings } from "#test-utils/attendees/pair-bookings.ts";
import {
  testAttendee,
  testGroup,
  testListingWithCount,
} from "#test-utils/factories.ts";

describe("GroupAttendeesPanel", () => {
  beforeAll(setupAdminPageTest);

  it("keeps one attendee row per booking line, each with its own check-in action", () => {
    const group = testGroup({ name: "Roster Group" });
    const listings = [
      testListingWithCount({ id: 1, name: "First Listing" }),
      testListingWithCount({ id: 2, name: "Second Listing" }),
    ];
    const attendees = [
      testAttendee({ id: 9, listing_id: 1, name: "Repeat Visitor" }),
      testAttendee({ id: 9, listing_id: 2, name: "Repeat Visitor" }),
    ];
    const html = String(
      GroupAttendeesPanel({
        allowedDomain: "localhost",
        attendees,
        group,
        listings,
        pairBookings: shownLineBookings(
          attendees.map((a) => ({ ...a, listingId: a.listing_id })),
        ),
        surface: surfaceCtx("owner", false, "servicing"),
      }),
    );
    // Per-line check-in is the point of this roster: the attendee's two
    // bookings stay two rows, each acting on its own listing.
    expectIncludesAll(html, [
      "/admin/listing/1/attendee/9/checkin",
      "/admin/listing/2/attendee/9/checkin",
      'title="First Listing"',
      'title="Second Listing"',
    ]);
  });

  it("returns operator actions to the Attendees tab, not the old detail anchor", () => {
    const group = testGroup({ id: 5, name: "Return Group" });
    const listings = [testListingWithCount({ id: 1, name: "Only Listing" })];
    const guest = testAttendee({ id: 3, listing_id: 1, name: "Guest" });
    const html = String(
      GroupAttendeesPanel({
        allowedDomain: "localhost",
        attendees: [guest],
        group,
        listings,
        pairBookings: shownLineBookings([{ ...guest, listingId: 1 }]),
        surface: surfaceCtx("owner", false, "servicing"),
      }),
    );
    expectIncludesAll(html, [
      'name="returnUrl"',
      'value="/admin/groups/5/attendees"',
      '<h2 id="attendees">Customers</h2>',
    ]);
  });
});
