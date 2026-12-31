/**
 * Listing attendee CSV export (GET /admin/listing/:id/export).
 *
 * Mirrors the on-screen attendee table — same date filter and check-in
 * filter — then renders the rows (with question answers) as CSV.
 */

import { activityStatement } from "#db/activity-log.ts";
import { readPageWithStatement, readWhenPresent } from "#db/fill-together.ts";
import { listingWithAttendeesRawPart } from "#db/listings/attendees.ts";
import { paymentReferenceIdsPart } from "#db/payment-references.ts";
import { questionDataPart } from "#db/questions/attendee-answers/reads.ts";
import { listingQuestionsPart } from "#db/questions/queries.ts";
import { settingsRead } from "#db/settings/read.ts";
import { csvResponse } from "#features/admin/actions.ts";
import { generateAttendeesCsv } from "#features/attendees/csv.ts";
import { notFoundResponse } from "#features/http/response.ts";
import { pageGuardAt } from "#features/http/route-gates.ts";
import type { TypedRouteHandler } from "#features/http/router.ts";
import { attendeeListOrder } from "#shared/attendees/list-controls.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { completePaymentAttendees, filterAttendees } from "./attendees.tsx";
import { openRosterDay, rosterSelection } from "./view.ts";

export const handleAdminListingExport: TypedRouteHandler<
  "GET /admin/listing/:id/export"
> = (request, { id }) =>
  pageGuardAt("/admin/listing/:id/export")(request, async () => {
    const loaded = await readWhenPresent(listingWithAttendeesRawPart(id), {
      questions: listingQuestionsPart(id),
    });
    if (!loaded) return notFoundResponse();
    const {
      primary: { attendeesRaw, listing },
      questions,
    } = loaded;
    const { state } = rosterSelection(
      listing,
      new URL(request.url).searchParams,
    );
    const { date: dateFilter, checkin, sort } = state;
    const privateKey = await requireRequestPrivateKey();
    const filteredByDate = await openRosterDay(
      attendeesRaw,
      dateFilter,
      privateKey,
    );
    const isDaily = listing.listingType === "daily";
    const activity = await activityStatement({
      listing,
      message: `CSV exported for '${listing.name}'${
        dateFilter ? ` (date: ${dateFilter})` : ""
      }`,
    });
    const { paymentReferenceAttendeeIds, questionData } =
      await readPageWithStatement(
        {
          paymentReferenceAttendeeIds: paymentReferenceIdsPart(filteredByDate),
          questionData: questionDataPart(
            { questions },
            [listing.id],
            filteredByDate.map((attendee) => attendee.id),
            privateKey,
          ),
        },
        activity,
      );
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
    return csvResponse(csv, filename);
  });
