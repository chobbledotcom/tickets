/** The roster's check-in routes. One page for a multi-ticket line's
 * Check In / Check Out link, and the POST both that page and the quantity 1
 * toggle submit. One module so the listing-scoped attendee routes file stays
 * under its line budget. */

import { ticketCount } from "#booking/ticket-moves.ts";
import { moveTicketsAndLog, ticketsWord } from "#db/attendees/door-moves.ts";
import { hasActiveBookingLine } from "#db/attendees/queries.ts";
import { t } from "#i18n";
import { pageGuardFor } from "#routes/auth.ts";
import { errorRedirect, htmlResponse, redirect } from "#routes/response.ts";
import { getSearchParam } from "#routes/url.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { localDestinationOr } from "#shared/url-safety.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { attendeeCheckinQuantityPage } from "#templates/admin/attendees/checkin-quantity.tsx";
import {
  attendeeBookingFormAction,
  withAttendeeBooking,
} from "./attendees-route-helpers.ts";
/** Refuse the action if the customer no longer holds a place. */
export const refuseIfNoActiveBookingLine = async (
  attendeeId: number,
  listingId: number,
  url: string,
  message: string,
): Promise<Response | null> =>
  (await hasActiveBookingLine(attendeeId, listingId))
    ? null
    : errorRedirect(url, message, undefined, 409);

/** Handle GET /admin/listing/:listingId/attendee/:attendeeId/checkin — the
 * quantity page a multi-ticket line's roster link opens. The same gate and
 * loader as the POST, so a link never promises a page the route refuses. */
export const handleAttendeeCheckinGet = (
  request: Request,
  { attendeeId, listingId }: { attendeeId: number; listingId: number },
): Promise<Response> =>
  pageGuardFor(
    adminDestinationAt(
      "/admin/listing/:listingId/attendee/:attendeeId/checkin",
    ),
  )(request, (session) =>
    withAttendeeBooking(
      listingId,
      attendeeId,
    )(({ attendee, listing }) =>
      htmlResponse(
        attendeeCheckinQuantityPage({
          attendee,
          filter: getSearchParam(request, "return_filter"),
          listingName: listing.name,
          returnUrl: localDestinationOr(
            getSearchParam(request, "return_url"),
            "",
          ),
          session,
        }),
      ),
    ),
  );

/** Keep the roster filter on the Attendees tab. */
const rosterLanding = (form: FormParams, listingId: number): string => {
  const filterValue = form.getString("returnFilter");
  const filterQs =
    filterValue === "in" || filterValue === "out"
      ? `?filter=${filterValue}`
      : "";
  return `/admin/listing/${listingId}/attendees${filterQs}`;
};

/** The context is the person's whole booking on the listing, so a stale
 * page's count cannot overshoot either direction. Admit caps at what the
 * pair owes, and release stops at zero. */
export const handleAttendeeCheckin = attendeeBookingFormAction(
  "/admin/listing/:listingId/attendee/:attendeeId/checkin",
  async (data, _session, form, listingId, attendeeId) => {
    // Refuse on a no-quantity ghost row (checked against the exact (attendee,
    // listing) pair). moveTickets no-ops anyway, but this keeps the message
    // honest.
    const refusal = await refuseIfNoActiveBookingLine(
      attendeeId,
      listingId,
      `/admin/listing/${listingId}`,
      t("admin.checkin.no_quantity_line"),
    );
    if (refusal) return refusal;

    const target = rosterLanding(form, listingId);
    // The direction is the form's one choice between opposite writes, so
    // only the exact true/false the forms post counts. Anything else is a
    // damaged form, not a silent admission.
    const direction = form.getString("checkIn");
    if (direction !== "true" && direction !== "false") {
      return errorRedirect(target, t("admin.checkin.invalid_direction"));
    }
    // Every form names its count. A roster line that shows only part of the
    // booking (one date, one filter) cannot move the rest.
    const count = parsePositiveInt(form.getString("quantity"));
    if (count === null) {
      return errorRedirect(target, t("admin.checkin.invalid_ticket_count"));
    }

    const returnUrl = localDestinationOr(form.get("returnUrl"), target);
    const status = direction === "true" ? "in" : "out";
    const moved = ticketCount(
      await moveTicketsAndLog(
        direction === "true" ? "admit" : "release",
        [{ attendeeId, count, listingId }],
        (move) =>
          `Customer checked ${status} ${ticketsWord(move.count)} for '${data.listing.name}'`,
      ),
    );
    // Another request moved every ticket first.
    if (moved === 0) {
      return errorRedirect(
        target,
        t("admin.checkin.no_tickets_moved"),
        undefined,
        409,
      );
    }

    const tickets = ticketsWord(moved);
    const flash =
      data.attendee.quantity > 1
        ? t("admin.checkin.checked_status_tickets", {
            name: data.attendee.name,
            status,
            tickets,
          })
        : t("admin.checkin.checked_status", {
            name: data.attendee.name,
            status,
          });
    return redirect(returnUrl, flash, true);
  },
);
