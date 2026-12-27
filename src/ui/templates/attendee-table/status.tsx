// effects: pure
import { remainingTickets } from "#booking/remaining-tickets.ts";
import type { PairBooking } from "#booking/ticket-moves.ts";
import { isServicing } from "#db/attendees/kind.ts";
import { siteAllowsAdminPost } from "#features/app/action-availability.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import type { AttendeeTableRow } from "#shared/attendee-table-rows.ts";
import { requireValue } from "#shared/required-value.ts";
import { ReturnUrlField } from "#shared/return-url-field.tsx";
import type { AttendeeTableOptions } from "#templates/attendee-table/types.ts";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Badge } from "#templates/components/badge.tsx";
import { type DisplayAttendee, hasTicketQuantity } from "#types";

/** A no-quantity row has no live customer ticket and cannot be checked in. */
export const noQuantityIndicator = (): JSX.Element => (
  <span class="muted small">{t("admin.attendee_table.no_quantity")}</span>
);

/** What one roster line's check-in controls read. */
type CheckinControlsProps = {
  attendee: DisplayAttendee;
  /** The whole booking this line belongs to on its listing. */
  booking: PairBooking;
  listingId: number;
  activeFilter: string;
  returnUrl: string | undefined;
};

/** The quantity page's URL, with the roster's return link threaded on so
 * the page lands the operator back on the view they came from. */
const checkinPageHref = (
  attendee: DisplayAttendee,
  listingId: number,
  activeFilter: string,
  returnUrl: string | undefined,
): string => {
  const href = `/admin/listing/${listingId}/attendee/${attendee.id}/checkin`;
  const params = new URLSearchParams(
    compact<[string, string]>([
      returnUrl ? ["return_url", returnUrl] : null,
      activeFilter !== "all" ? ["return_filter", activeFilter] : null,
    ]),
  );
  const query = params.toString();
  return query ? `${href}?${query}` : href;
};

type PartyState = "none_in" | "some_in" | "all_in";

const partyState = (booking: PairBooking): PartyState => {
  if (booking.checked_in === 0) return "none_in";
  return remainingTickets(booking) > 0 ? "some_in" : "all_in";
};

/** The one link a booking of several places shows. It always opens the page
 * that asks how many, so a part-admitted party reads "Check in/out" rather
 * than two links for the same page. */
const PARTY_LINKS: Record<
  PartyState,
  { labelKey: string; tone: "checkin" | "checkout" }
> = {
  all_in: { labelKey: "admin.attendee_table.check_out", tone: "checkout" },
  none_in: { labelKey: "admin.attendee_table.check_in", tone: "checkin" },
  some_in: { labelKey: "admin.attendee_table.check_in_out", tone: "checkin" },
};

/** One roster line's check-in controls. A single-ticket booking keeps the
 * direct toggle (one POST with no intermediate page), as pinned by the
 * roster Feature. A larger booking links to the quantity page instead. */
const CheckinControls = ({
  attendee,
  booking,
  listingId,
  activeFilter,
  returnUrl,
}: CheckinControlsProps): JSX.Element => {
  // The write spreads a count over all lines of the pair, so pick the control
  // from the whole booking.
  if (booking.quantity > 1) {
    const href = checkinPageHref(attendee, listingId, activeFilter, returnUrl);
    const { labelKey, tone } = PARTY_LINKS[partyState(booking)];
    return (
      <a class={`link-button ${tone}`} href={href}>
        {t(labelKey)}
      </a>
    );
  }
  const out = booking.checked_in > 0;
  return (
    <AdminPostForm
      action={`/admin/listing/${listingId}/attendee/${attendee.id}/checkin`}
      layout="inline"
    >
      <input name="checkIn" type="hidden" value={out ? "false" : "true"} />
      <input name="quantity" type="hidden" value="1" />
      <input name="returnFilter" type="hidden" value={activeFilter} />
      <ReturnUrlField returnUrl={returnUrl} />
      <button
        class={out ? "link-button checkout" : "link-button checkin"}
        type="submit"
      >
        {out
          ? t("admin.attendee_table.check_out")
          : t("admin.attendee_table.check_in")}
      </button>
    </AdminPostForm>
  );
};

/** The read-only state badge shown when the toggle form is refused. It
 * reads the whole booking, so a part-admitted party shows how many are in. */
const checkinStateBadge = (booking: PairBooking): JSX.Element => {
  if (booking.checked_in === 0) {
    return (
      <span class="muted small">
        {t("admin.attendee_table.not_checked_in_badge")}
      </span>
    );
  }
  return remainingTickets(booking) > 0 ? (
    <Badge variant="ok">
      {t("attendee_form.checked_in_count", {
        count: booking.checked_in,
        total: booking.quantity,
      })}
    </Badge>
  ) : (
    <Badge variant="ok">{t("admin.attendee_table.checked_in_badge")}</Badge>
  );
};

/** Build the status-cell renderer for one attendee table. */
export const createStatusRenderer = (
  options: AttendeeTableOptions,
): ((row: AttendeeTableRow) => JSX.Element) => {
  const stateOnly =
    (options.showCheckinState && options.showCheckin === false) ||
    !siteAllowsAdminPost("listingAttendeeCheckin");
  return (row) => {
    const attendee = row.attendee;
    if (isServicing(attendee.kind)) {
      return (
        <span class="servicing-event" data-servicing="true">
          {t("admin.attendee_table.servicing")}
        </span>
      );
    }
    if (!hasTicketQuantity(attendee)) return noQuantityIndicator();
    if (attendee.refunded) {
      return (
        <Badge variant="alert">
          {t("admin.attendee_table.refunded_badge")}
        </Badge>
      );
    }
    const booking = requireValue(
      row.booking,
      `Attendee ${attendee.id} has no booking read`,
    );
    if (stateOnly) {
      return checkinStateBadge(booking);
    }
    return CheckinControls({
      activeFilter: options.activeFilter ?? "all",
      attendee,
      booking,
      listingId: requireValue(
        row.listings[0],
        `Attendee ${attendee.id} has no listing`,
      ).id,
      returnUrl: options.returnUrl,
    });
  };
};
