/**
 * Shared helpers for the attendee Logistics tab test files: create attendees
 * with bookings, GET the tab as the admin, and POST its form.
 */

import { expect } from "@std/expect";
import type { ListingBooking } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import { updateListing } from "#db/listings/records.ts";
import { records } from "#db/record-table.ts";
import { settings } from "#db/settings.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { getTestSession } from "#test-utils/session.ts";
import { featureSetting } from "#test-utils/settings.ts";

/** A saved delivery window without an assigned van. */
export const unassignedWindow = {
  endAgentId: null,
  endTime: "16:00",
  startAgentId: null,
  startTime: "08:00",
};

/** Create an attendee with the given bookings, returning their id. */
export const makeAttendee = async (
  name: string,
  bookings: ListingBooking[],
): Promise<number> => {
  const result = await attendeesApi.createAttendeeAtomic({
    bookings,
    email: "",
    name,
  });
  // Callers pass listings with capacity, so the booking always succeeds; cast
  // the union rather than guard (a never-taken failure branch would be an
  // uncovered line).
  return (result as Extract<typeof result, { success: true }>).attendees[0]!.id;
};

/** GET an attendee's Logistics tab HTML as the admin. */
export const logisticsTabHtml = async (attendeeId: number): Promise<string> => {
  const { cookie } = await getTestSession();
  const response = await awaitTestRequest(
    `/admin/attendees/${attendeeId}/logistics`,
    { cookie },
  );
  expect(response.status).toBe(200);
  return response.text();
};

export const deliveredListingSetup = async (
  agentName: string,
  attendeeName: string,
) => {
  settings.setForTest(featureSetting("logistics"));
  const listing = await createTestListing({ maxAttendees: 10 });
  await updateListing(listing.id, { usesLogistics: true });
  const van = await records.logistics_agents.insert({ name: agentName });
  const id = await makeAttendee(attendeeName, [{ listingId: listing.id }]);
  return { id, listing, van };
};
