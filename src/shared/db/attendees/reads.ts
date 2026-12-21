// effects: pure
/**
 * Reads of the attendees table that more than one module needs.
 */

import { inQuery, type ValuesStatement } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";

/** The id of the attendee that a ticket token index names. The table goes by
 *  its own word, so a read of attendees can hold this read. */
export const attendeeIdOfToken = (tokenIndex: string) =>
  from(tables.attendees)
    .as("tokenHolder")
    .where({ ticketTokenIndex: tokenIndex })
    .pick("id");

/** One contact per person, even when several records name the same attendee. */
export const sealedContactsOf = (
  ids: readonly number[] | ValuesStatement<number>,
) =>
  from(tables.attendees)
    .where("sql" in ids ? (attendee) => inQuery(attendee.id, ids) : { id: ids })
    .pick("id", "piiBlob");
