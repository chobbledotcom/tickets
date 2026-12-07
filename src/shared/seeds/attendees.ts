/** Customer rows for a seeded listing. Every row is free: this page exists for
 *  local development and staging, so no generated listing takes a payment. */

import { generateTicketToken } from "#crypto/utils.ts";
import { buildAttendeeInsert } from "#db/attendees/create.ts";
import { attendeeByToken } from "#db/attendees/create-batch.ts";
import { encryptAttendeeFields } from "#db/attendees/pii.ts";
import { valued } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import {
  DEMO_ADDRESSES,
  DEMO_EMAILS,
  DEMO_NAMES,
  DEMO_PHONES,
  DEMO_SPECIAL_INSTRUCTIONS,
  randomChoice,
} from "#shared/demo/samples.ts";

/** The attendee row and its booking row, both free. The booking of a daily
 *  listing carries the span of its days. */
export const prepareAttendee = async (
  listingId: number,
  quantity: number,
  span: { endAt: string | null; startAt: string | null },
): Promise<SqlStatement[]> => {
  const enc = await encryptAttendeeFields(
    {
      address: randomChoice(DEMO_ADDRESSES),
      email: randomChoice(DEMO_EMAILS),
      name: randomChoice(DEMO_NAMES),
      paymentId: "",
      phone: randomChoice(DEMO_PHONES),
      special_instructions: randomChoice(DEMO_SPECIAL_INSTRUCTIONS),
    },
    generateTicketToken(),
  );
  return [
    buildAttendeeInsert(enc, { statusId: null }),
    insertInto(tables.listing_attendees, {
      attendeeId: valued<number>(attendeeByToken(enc.ticketTokenIndex)),
      ...span,
      listingId,
      quantity,
    }),
  ];
};
