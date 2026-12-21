/**
 * Listing attendee CSV export (GET /admin/listing/:id/export).
 *
 * Mirrors the on-screen attendee table — same date filter and check-in
 * filter — then renders the rows (with question answers) as CSV.
 */

import { logActivity } from "#db/activity-log.ts";
import { getListingWithAttendeesRaw } from "#db/listings/attendees.ts";
import { getAttendeeIdsWithPaymentReference } from "#db/payment-references.ts";
import { settingsRead } from "#db/settings/read.ts";
import { csvResponse } from "#routes/admin/actions.ts";
import { generateAttendeesCsv } from "#routes/admin/attendees-csv.ts";
import { notFoundResponse } from "#routes/response.ts";
import { pageGuardAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { attendeeListOrder } from "#shared/attendee-list-controls.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  completePaymentAttendees,
  filterAttendees,
} from "#templates/admin/listings/attendees.tsx";
import {
  loadListingQuestionData,
  openRosterDay,
  rosterSelection,
} from "./listings-view.ts";

export const handleAdminListingExport: TypedRouteHandler<
  "GET /admin/listing/:id/export"
> = (request, { id }) =>
  pageGuardAt("/admin/listing/:id/export")(request, async () => {
    const result = await getListingWithAttendeesRaw(id);
    if (!result) return notFoundResponse();
    const { listing, attendeesRaw } = result;
    const { state } = rosterSelection(
      listing,
      new URL(request.url).searchParams,
    );
    const { date: dateFilter, checkin, sort } = state;
    const filteredByDate = await openRosterDay(
      attendeesRaw,
      dateFilter,
      await requireRequestPrivateKey(),
    );
    const isDaily = listing.listingType === "daily";
    const paymentReferenceAttendeeIds =
      await getAttendeeIdsWithPaymentReference(filteredByDate);
    // Mirror the on-screen attendee table. Drop the failed-payment rows
    // that are split into the Failed Payments section. Then apply the
    // /in /out check-in filter and the roster's row order.
    const exported = attendeeListOrder(sort)(
      filterAttendees(
        completePaymentAttendees(
          listing,
          filteredByDate,
          paymentReferenceAttendeeIds,
        ),
        checkin,
      ),
    );

    const questionData = await loadListingQuestionData(
      listing.id,
      exported.map((a) => a.id),
    );

    const csv = generateAttendeesCsv(
      exported,
      isDaily,
      {
        listingDate: listing.date,
        listingLocation: listing.location,
      },
      questionData,
      settingsRead.timezone,
    );
    const sanitizedName = listing.name.replace(/[^a-zA-Z0-9]/g, "_");
    const filename = dateFilter
      ? `${sanitizedName}_${dateFilter}_attendees.csv`
      : `${sanitizedName}_attendees.csv`;
    await logActivity(
      `CSV exported for '${listing.name}'${
        dateFilter ? ` (date: ${dateFilter})` : ""
      }`,
      listing,
    );
    return csvResponse(csv, filename);
  });
