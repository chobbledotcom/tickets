/**
 * Checking someone in from a listing's roster: what it writes down, where it
 * sends the operator back to, and the one row it refuses.
 */

import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { activityMessages } from "#test-utils/activity-log.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions.ts";
import {
  adminCheckinPost,
  emptyBookingLine,
  setupListingAndAttendee,
} from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("what a check-in writes down", { db: true }, () => {
  test("records the direction in the listing's history", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      listing: { name: "Sports Day" },
      name: "Ada Lovelace",
    });

    await adminCheckinPost(listing.id, attendee.id, {
      adminCheckinPost: "true",
    });
    await adminCheckinPost(listing.id, attendee.id, {
      adminCheckinPost: "false",
    });

    const history = await activityMessages();
    assertArrayIncludes(history, [
      "Customer checked in 1 ticket for 'Sports Day'",
    ]);
    assertArrayIncludes(history, [
      "Customer checked out 1 ticket for 'Sports Day'",
    ]);
  });

  test("says which way round it went", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Grace Hopper",
    });

    const { response: went } = await adminCheckinPost(listing.id, attendee.id, {
      adminCheckinPost: "true",
    });
    const { response: came } = await adminCheckinPost(listing.id, attendee.id, {
      adminCheckinPost: "false",
    });

    expectRedirectWithFlash(
      `/admin/listing/${listing.id}/attendees`,
      "Checked Grace Hopper in",
    )(went);
    expectRedirectWithFlash(
      `/admin/listing/${listing.id}/attendees`,
      "Checked Grace Hopper out",
    )(came);
  });

  test("refuses a direction the forms never post", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Mangled Form",
    });

    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      adminCheckinPost: "sideways",
    });

    expectRedirectWithFlash(
      `/admin/listing/${listing.id}/attendees`,
      "Invalid check-in direction",
      false,
    )(response);
    const refused = await activityMessages();
    expect(refused.filter((message) => message.includes("checked"))).toEqual(
      [],
    );
  });

  test("a check-in that moves nothing says so", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      listing: { name: "Quiet Door" },
      name: "Twice Told",
    });
    await adminCheckinPost(listing.id, attendee.id, {
      adminCheckinPost: "true",
    });

    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      adminCheckinPost: "true",
    });

    expectRedirectWithFlash(
      `/admin/listing/${listing.id}/attendees`,
      "No tickets moved",
      false,
    )(response);
    const history = await activityMessages();
    expect(history.filter((message) => message.includes("checked"))).toEqual([
      "Customer checked in 1 ticket for 'Quiet Door'",
    ]);
  });
});

describeWithEnv("where a check-in lands", { db: true }, () => {
  test("keeps a filter of in or out", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Filtered",
    });

    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      returnFilter: "in",
    });

    assertStringIncludes(
      response.headers.get("location") ?? "",
      `/admin/listing/${listing.id}/attendees?filter=in`,
    );
  });

  test("drops a filter it does not offer", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Unfiltered",
    });

    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      returnFilter: "sideways",
    });

    const location = response.headers.get("location")!;
    assertStringIncludes(location, `/admin/listing/${listing.id}/attendees`);
    assert(!location.includes("filter="));
  });
});

describeWithEnv("a roster row with no places on it", { db: true }, () => {
  test("cannot be checked in, and says why", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Gave It Up",
    });
    await emptyBookingLine(listing.id, attendee.id);

    const { response } = await adminCheckinPost(listing.id, attendee.id);

    expectRedirectWithFlash(
      `/admin/listing/${listing.id}`,
      "Cannot check in a no-quantity line",
      false,
    )(response);
  });

  test("refuses back to the page the form came from", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Gave It Up Too",
    });
    await emptyBookingLine(listing.id, attendee.id);

    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      returnUrl: `/admin/listing/${listing.id}/scanner`,
    });

    expectRedirectWithFlash(
      `/admin/listing/${listing.id}/scanner`,
      "Cannot check in a no-quantity line",
      false,
    )(response);
  });

  test("is left alone by the refusal", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      listing: { name: "Untouched Listing" },
      name: "Untouched",
    });
    await emptyBookingLine(listing.id, attendee.id);

    await adminCheckinPost(listing.id, attendee.id);

    // No check-in line at all, whatever count it would name.
    expect(
      (await activityMessages()).filter((message) =>
        message.startsWith("Customer checked"),
      ),
    ).toEqual([]);
  });
});
