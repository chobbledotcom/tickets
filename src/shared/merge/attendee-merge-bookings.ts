import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import { bookingRowDelete } from "#db/attendees/booking-rows.ts";
import { bookingSlotKey } from "#db/attendees/booking-slot.ts";
import {
  moveLineAnswerHistory,
  moveRemovedLineAnswerHistory,
} from "#db/questions/attendee-answers/at-booking.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import type { AttendeeMergeDiffBookingItem } from "#shared/merge/attendee-merge-types.ts";
import { copiedBookingColumns } from "#shared/merge/booking-copy.ts";

/** Build an INSERT that copies a source booking to the target. `refunded` is
 *  projected from the ledger, whose repoint moves the refund legs. */
const bookingInsertStatement = (
  targetId: number,
  booking: ListingAttendeeRow,
): SqlStatement =>
  insertInto(tables.listing_attendees, {
    ...copiedBookingColumns(booking),
    attendeeId: targetId,
    // A quantity-0 line carries no check-in, so a ghost cannot arrive checked in.
    checkedIn: booking.quantity > 0 ? booking.checked_in : 0,
  });

type HistorySlot = Parameters<typeof moveLineAnswerHistory>[2][number];

/** Delete replaced slots, copy source rows, then move their original answers
 * and those of the source's removed lines before the merge removes the source
 * rows. `copiedRows` keys each copied row by its slot. */
export const mergeBookingWrites = (
  sourceId: number,
  targetId: number,
  items: AttendeeMergeDiffBookingItem[],
  copiesSource: (item: AttendeeMergeDiffBookingItem) => boolean,
): {
  bookingsMoved: number;
  bookingsReplacedTarget: number;
  bookingsSkipped: number;
  copiedRows: Set<string>;
  rowStatements: SqlStatement[];
} => {
  const rowStatements = [moveRemovedLineAnswerHistory(sourceId, targetId)];
  const inserts: SqlStatement[] = [];
  const movedSlots: HistorySlot[] = [];
  let bookingsMoved = 0;
  let bookingsReplacedTarget = 0;
  let bookingsSkipped = 0;

  for (const item of items) {
    const row = item.sourceBooking;
    if (item.conflictClass === "moveable") {
      bookingsMoved++;
    } else if (item.targetBooking && copiesSource(item)) {
      rowStatements.push(bookingRowDelete(targetId, row));
      bookingsReplacedTarget++;
    } else {
      bookingsSkipped++;
      continue;
    }
    inserts.push(bookingInsertStatement(targetId, row));
    movedSlots.push([
      row.listing_id,
      row.start_at,
      row.parent_listing_id,
      row.package_group_id,
    ]);
  }

  for (const insert of inserts) rowStatements.push(insert);
  if (movedSlots.length > 0) {
    rowStatements.push(moveLineAnswerHistory(sourceId, targetId, movedSlots));
  }
  return {
    bookingsMoved,
    bookingsReplacedTarget,
    bookingsSkipped,
    copiedRows: new Set(movedSlots.map((slot) => bookingSlotKey(...slot))),
    rowStatements,
  };
};
