// effects: pure
import type { PairBookings } from "#booking/ticket-moves.ts";
import type { BookingLine } from "#db/attendee-types.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import {
  type AttendeeTableRow,
  attendeeLineRow,
  withPairBookings,
} from "#shared/attendee-table-rows.ts";
import {
  AttendeeTableBlock,
  attendeeTableOptions,
} from "#templates/admin/attendee-table-block.tsx";
import type { AttendeeQuestionData } from "#templates/attendee-table/types.ts";
import type { DisplayAttendee, Group, ListingWithCount } from "#types";

type GroupCustomer = DisplayAttendee & BookingLine;

/** Keep one row per booking line so each line has its own check-in button. */
const buildAttendeeRows = (
  attendees: GroupCustomer[],
  listings: ListingWithCount[],
  pairBookings: PairBookings,
): AttendeeTableRow[] => {
  const listingMap = new Map(
    listings.map((listing) => [listing.id, listing] as const),
  );
  // These attendees are scoped to this group's loaded listings.
  return withPairBookings(pairBookings)(
    attendees.map((attendee) =>
      attendeeLineRow(
        attendee,
        requiredMapValue(listingMap, attendee.listing_id),
      ),
    ),
  );
};

/** The Attendees tab's booking lines across every listing in the group. */
export const GroupAttendeesPanel = ({
  group,
  listings,
  attendees,
  allowedDomain,
  pairBookings,
  phonePrefix,
  questionData,
  surface,
}: {
  group: Group;
  listings: ListingWithCount[];
  attendees: GroupCustomer[];
  allowedDomain: string;
  pairBookings: PairBookings;
  phonePrefix?: string;
  questionData?: AttendeeQuestionData;
  surface: AdminSurfaceContext;
}): JSX.Element => (
  <article>
    <h2 id="attendees">{t("terms.attendees")}</h2>
    <AttendeeTableBlock
      options={attendeeTableOptions({
        allowedDomain,
        phonePrefix,
        questionData,
        returnUrl: `/admin/groups/${group.id}/attendees`,
        rows: buildAttendeeRows(attendees, listings, pairBookings),
        showDate: listings.some((listing) => listing.listingType === "daily"),
        showListing: true,
        surface,
      })}
    />
  </article>
);
