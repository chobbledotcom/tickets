/** A refusal must leave every column intact, including listing totals and ledger legs. */
import { queryAllPrimary } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import {
  type RowOf,
  type TableHandle,
  type TableName,
  tables,
} from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import {
  liveBookingOfAttendees,
  liveListingRefusal,
} from "#db/subscriptions.ts";

export type RecordSnapshot = {
  attendees: RowOf<"attendees">[];
  bookings: RowOf<"listing_attendees">[];
  listings: RowOf<"listings">[];
  answers: RowOf<"attendee_answers">[];
  transfers: RowOf<"transfers">[];
};

/** Compare stored bytes, not decoded values. A second encryption of the
 * same text must count as a change on refusal. */
const stored = <Name extends TableName>(table: TableHandle<Name>) =>
  typedSql<RowsStatement<RowOf<Name>>>(
    sql`${from(table).everyColumn()} ORDER BY id`,
  );

const records = [
  stored(tables.attendees),
  stored(tables.listing_attendees),
  stored(tables.listings),
  stored(tables.attendee_answers),
  stored(tables.transfers),
] as const;

export const readRecordSnapshot = async (): Promise<RecordSnapshot> => {
  const [attendees, bookings, listings, answers, transfers] =
    await readBatchPrimary(records);
  return { answers, attendees, bookings, listings, transfers };
};

export const readRecordBefore = async (protectedAttendee: number) => ({
  before: await readRecordSnapshot(),
  listingRefusal: await liveListingRefusal(11),
  liveRead:
    (await queryAllPrimary(liveBookingOfAttendees([protectedAttendee])))
      .length > 0,
});
