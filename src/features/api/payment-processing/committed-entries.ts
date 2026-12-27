import type { BlindIndex } from "#crypto/sealed.ts";
import {
  ATTENDEE_ROW,
  BOOKING_ROW,
  pricePaidFromLedger,
  remainingBalanceFromLedger,
} from "#db/attendees/select.ts";
import { queryAllPrimary } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  type CreatedEntry,
  pairEntriesByListing,
} from "#features/api/payment-processing/create.ts";
import type { ValidatedItem } from "#features/api/payment-processing/package-pricing.ts";
import type { ValidatedSession } from "#features/api/webhook-types.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import { pickContactInfo } from "#shared/contact-info.ts";

type CommittedBookingRow = {
  created: string;
  date: string | null;
  end_date: string | null;
  kind: string;
  listing_id: number;
  package_group_id: number;
  parent_listing_id: number;
  price_paid: number;
  quantity: number;
  remaining_balance: number;
  status_id: number | null;
  ticket_token_index: BlindIndex;
  webhooks_pending: number;
};

/** Rebuild completion entries from committed primary rows and signed contact
 * data. The callback already holds the exact PII encrypted into the attendee. */
export const committedEntries = async (
  attendeeId: number,
  ticketToken: string,
  session: ValidatedSession["session"],
  intent: BookingIntent,
  validatedItems: ValidatedItem[],
): Promise<CreatedEntry[]> => {
  const rows =
    await queryAllPrimary<CommittedBookingRow>(sql`SELECT attendee.created,
                   SUBSTR(listingAttendee.start_at, 1, 10) AS date,
                   SUBSTR(listingAttendee.end_at, 1, 10) AS end_date,
                   attendee.kind,
                   listingAttendee.listing_id,
                   listingAttendee.package_group_id,
                   listingAttendee.parent_listing_id,
                   ${pricePaidFromLedger(BOOKING_ROW)},
                   listingAttendee.quantity,
                   ${remainingBalanceFromLedger(ATTENDEE_ROW.id)},
                   attendee.status_id,
                   attendee.ticket_token_index,
                   attendee.webhooks_pending
            FROM attendees AS attendee
            JOIN listing_attendees AS listingAttendee
              ON listingAttendee.attendee_id = attendee.id
            WHERE attendee.id = ${attendeeId}
            ORDER BY listingAttendee.id`);
  const attendees: CreatedEntry["attendee"][] = rows.map((row) => ({
    ...pickContactInfo(intent),
    attachment_downloads: 0,
    checked_in: 0,
    created: row.created,
    date: row.date,
    end_date: row.end_date,
    id: attendeeId,
    kind: row.kind,
    lat: "",
    listing_id: row.listing_id,
    lng: "",
    package_group_id: row.package_group_id,
    parent_listing_id: row.parent_listing_id,
    /* jscpd:ignore-start -- flat attendee row projection */
    payment_id: session.paymentReference,
    pii_blob: "",
    price_paid: String(row.price_paid),
    quantity: row.quantity,
    refunded: false,
    remaining_balance: row.remaining_balance,
    split_logistics_agents: false,
    status_id: row.status_id,
    ticket_token: ticketToken,
    /* jscpd:ignore-end */
    ticket_token_index: row.ticket_token_index,
    webhooks_pending: row.webhooks_pending,
  }));
  return pairEntriesByListing(attendees, validatedItems);
};
