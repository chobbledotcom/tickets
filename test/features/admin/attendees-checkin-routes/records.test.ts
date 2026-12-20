/**
 * Checking someone in from a listing's roster: what it writes down, where it
 * sends the operator back to, and the one row it refuses.
 */

import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { activityMessages } from "#test-utils/activity-log.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import {
  adminCheckinPost,
  emptyBookingLine,
  setupListingAndAttendee,
} from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("what a check-in writes down", { db: true }, () => {
  it("records the direction in the listing's history", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      listing: { name: "Sports Day" },
      name: "Ada Lovelace",
    });

    await adminCheckinPost(listing.id, attendee.id, { checkIn: "true" });
    await adminCheckinPost(listing.id, attendee.id, { checkIn: "false" });

    const history = await activityMessages();
    assertArrayIncludes(history, [
      "Customer checked in 1 ticket for 'Sports Day'",
    ]);
    assertArrayIncludes(history, [
      "Customer checked out 1 ticket for 'Sports Day'",
    ]);
  });

  it("says which way round it went", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Grace Hopper",
    });

    const { response: went } = await adminCheckinPost(listing.id, attendee.id, {
      checkIn: "true",
    });
    const { response: came } = await adminCheckinPost(listing.id, attendee.id, {
      checkIn: "false",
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

  it("refuses a direction the forms never post", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Mangled Form",
    });

    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      checkIn: "sideways",
    });

    await expectFormError(response, "Invalid check-in direction");
    const refused = await activityMessages();
    expect(refused.filter((message) => message.includes("checked"))).toEqual(
      [],
    );
  });

  it("a check-in that moves nothing says so", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      listing: { name: "Quiet Door" },
      name: "Twice Told",
    });
    await adminCheckinPost(listing.id, attendee.id, { checkIn: "true" });

    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      checkIn: "true",
    });

    await expectFormError(response, "No tickets moved", 409);
    const history = await activityMessages();
    expect(history.filter((message) => message.includes("checked"))).toEqual([
      "Customer checked in 1 ticket for 'Quiet Door'",
    ]);
  });
});

describeWithEnv("where a check-in lands", { db: true }, () => {
  it("keeps a filter of in or out", async () => {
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

  it("returns to the filtered roster after a check-in with an unsafe link", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Local Guest",
    });
    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      checkIn: "true",
      returnFilter: "out",
      returnUrl: "https://example.org/outside",
    });
    expectRedirectWithFlash(
      `/admin/listing/${listing.id}/attendees?filter=out`,
      "Checked Local Guest in",
    )(response);
    const { response: repeat } = await adminCheckinPost(
      listing.id,
      attendee.id,
    );
    await expectFormError(repeat, "No tickets moved", 409);
  });

  it("drops a filter it does not offer", async () => {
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
  it("cannot be checked in, and says why", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Gave It Up",
    });
    await emptyBookingLine(listing.id, attendee.id);

    const { response } = await adminCheckinPost(listing.id, attendee.id);

    await expectFormError(response, "Cannot check in a no-quantity line", 409);
  });

  it("renders the listing, not the submitted return address", async () => {
    const { attendee, listing } = await setupListingAndAttendee({
      name: "Gave It Up Too",
    });
    await emptyBookingLine(listing.id, attendee.id);

    const { response } = await adminCheckinPost(listing.id, attendee.id, {
      returnUrl: "/admin/privacy",
    });

    const html = await expectFormError(
      response,
      "Cannot check in a no-quantity line",
      409,
    );
    assertStringIncludes(html, `/admin/listing/${listing.id}/attendees`);
  });

  it("is left alone by the refusal", async () => {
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
