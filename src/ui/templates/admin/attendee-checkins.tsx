/**
 * The "Manage check-ins" rail button and the modal markup for an order. The
 * client opens a template by id. Each row saves an absolute checked-in count
 * by translating it to the existing check-in route's delta.
 */

import { sumOf } from "#fp";
import { t } from "#i18n";
import type { AttendeeBooking } from "#routes/admin/attendee-form-dates.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";

/** One check-in row per listing, with sibling lines for the same listing
 * folded into one count. */
const checkinLines = (bookings: readonly AttendeeBooking[]) =>
  bookings
    .filter(
      (booking, index) =>
        bookings.findIndex(
          (candidate) => candidate.listingId === booking.listingId,
        ) === index,
    )
    .map((first) => {
      const rows = bookings.filter(
        (booking) => booking.listingId === first.listingId,
      );
      return {
        checkedIn: sumOf((booking: AttendeeBooking) => booking.checkedIn)(rows),
        dateLabel: first.startAt
          ? formatDateRangeLabel(first.startAt, first.endAt)
          : first.date
            ? formatDatetimeShort(first.date)
            : "",
        listingId: first.listingId,
        listingName: first.listingName,
        quantity: sumOf((booking: AttendeeBooking) => booking.quantity)(rows),
      };
    })
    .filter((line) => line.quantity > 0);

export const AttendeeCheckins = ({
  attendeeId,
  bookings,
}: {
  attendeeId: number;
  bookings: AttendeeBooking[];
}): JSX.Element | null => {
  const lines = checkinLines(bookings);
  if (lines.length === 0) return null;
  return (
    <>
      <button
        class="btn"
        data-attendee-checkins={attendeeId}
        data-attendee-checkins-title={t("attendee_checkins.title")}
        type="button"
      >
        {t("attendee_checkins.title")}
      </button>
      <template id="attendee-checkins-template">
        <div class="attendee-checkins">
          <p class="muted">{t("attendee_checkins.intro")}</p>
          {lines.map((line) => (
            <CsrfForm
              action={`/admin/listing/${line.listingId}/attendee/${attendeeId}/checkin`}
              class="attendee-checkin-form"
              data-checked-in={String(line.checkedIn)}
              data-checkin-form
            >
              <input
                name="returnUrl"
                type="hidden"
                value={`/admin/attendees/${attendeeId}`}
              />
              <input name="checkIn" type="hidden" value="" />
              <input name="quantity" type="hidden" value="" />
              <div class="attendee-checkin-row">
                <strong>
                  {line.listingName}
                  {line.dateLabel === "" ? "" : ` (${line.dateLabel})`}
                </strong>
                <label>
                  {t("attendee_form.checked_in")}
                  <select name="checkedIn">
                    {Array.from({ length: line.quantity + 1 }, (_, count) => (
                      <option selected={count === line.checkedIn} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </label>
                <button class="btn" type="submit">
                  {t("common.save")}
                </button>
              </div>
            </CsrfForm>
          ))}
        </div>
      </template>
    </>
  );
};
