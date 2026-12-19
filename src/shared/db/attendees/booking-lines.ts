/** Customer booking lines with their attendee and optional listing names. */
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";

const isCustomerBooking = (
  line: Node<"listing_attendees", { attendee: Record<never, never> }>,
) => equal(line.attendee.kind, ATTENDEE_KIND);

/** Customer booking lines with their attendee and listing names. */
export const customerBookingRows = () =>
  from(tables.listing_attendees, { attendee: {}, listing: {} }).where(
    isCustomerBooking,
  );

/** Customer booking lines with their attendee only. */
export const customerBookingLines = () =>
  from(tables.listing_attendees, { attendee: {} }).where(isCustomerBooking);
