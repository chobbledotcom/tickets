import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import { bookingRowDelete } from "#db/attendees/booking-rows.ts";
import { bookingSlotKey, slotOfRow } from "#db/attendees/booking-slot.ts";
import {
  moveLineAnswerHistory,
  moveRemovedLineAnswerHistory,
} from "#db/questions/attendee-answers/at-booking.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  clearTerminalAllocationsForBookingRow,
  repointMergedAllocations,
} from "#db/stock/allocation-guards.ts";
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

/** What the merge does with one source booking. */
type BookingMove = "moved" | "replaced" | "skipped";

const bookingMoveOf = (
  item: AttendeeMergeDiffBookingItem,
  copiesSource: (item: AttendeeMergeDiffBookingItem) => boolean,
): BookingMove => {
  if (item.conflictClass === "moveable") return "moved";
  return item.targetBooking && copiesSource(item) ? "replaced" : "skipped";
};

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
  const moves = items.map((item) => ({
    move: bookingMoveOf(item, copiesSource),
    row: item.sourceBooking,
  }));
  const kinds = moves.map(({ move }) => move);
  const replaced = moves.filter(({ move }) => move === "replaced");
  const copied = moves.filter(({ move }) => move !== "skipped");
  const movedSlots = copied.map(({ row }) => slotOfRow(row));
  return {
    bookingsMoved: kinds.filter((kind) => kind === "moved").length,
    bookingsReplacedTarget: replaced.length,
    bookingsSkipped: kinds.filter((kind) => kind === "skipped").length,
    copiedRows: new Set(movedSlots.map((slot) => bookingSlotKey(...slot))),
    rowStatements: [
      moveRemovedLineAnswerHistory(sourceId, targetId),
      ...replaced.map(({ row }) =>
        clearTerminalAllocationsForBookingRow(targetId, row),
      ),
      ...replaced.map(({ row }) => bookingRowDelete(targetId, row)),
      ...copied.map(({ row }) => bookingInsertStatement(targetId, row)),
      ...(movedSlots.length > 0
        ? [
            moveLineAnswerHistory(sourceId, targetId, movedSlots),
            repointMergedAllocations(sourceId, targetId, movedSlots),
          ]
        : []),
    ],
  };
};
