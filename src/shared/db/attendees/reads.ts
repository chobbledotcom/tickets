// effects: pure
/**
 * Reads of the attendees table that more than one module needs.
 */

import { idAmong, type SelectedIds } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";

/** The id of the attendee that a ticket token index names. The table goes by
 *  its own word, so a read of attendees can hold this read. */
export const attendeeIdOfToken = (tokenIndex: string) =>
  from(tables.attendees)
    .as("tokenHolder")
    .where({ ticketTokenIndex: tokenIndex })
    .pick("id");

/** One row per person, even when several bookings name the same attendee. */
export const attendeesWithIds = (ids: SelectedIds) =>
  from(tables.attendees).where((attendee) => idAmong(attendee.id, ids));

export const sealedContactsOf = (ids: SelectedIds) =>
  attendeesWithIds(ids).pick("id", "piiBlob");
