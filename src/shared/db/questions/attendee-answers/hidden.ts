/** Answers for tickets that a booking line no longer books. A line that loses
 * tickets keeps their answers, so the operator can raise the quantity again
 * or delete them. */

import { executeBatchWithResults } from "#db/client.ts";
import { type ReadByIds, rowsForIds } from "#db/rows-for-ids.ts";
import { sql, sqlRows } from "#db/sql.ts";
import { mapBy } from "#fp";
import { requireValue } from "#shared/required-value.ts";

type HiddenCountRow = { attendee_id: number; hidden: number };

/** How many hidden answers each attendee holds. An attendee with none is
 * absent. One indexed read for the whole list. */
export const countHiddenLineAnswers: ReadByIds<number> = async (attendeeIds) =>
  mapBy(
    "attendee_id",
    (row: HiddenCountRow) => row.hidden,
  )(
    await rowsForIds<HiddenCountRow>(
      attendeeIds,
      (idSlots) =>
        sql`SELECT attendee_answer.attendee_id, COUNT(*) AS hidden
           FROM attendee_answers AS attendee_answer
           INNER JOIN listing_attendees AS line
             ON line.id = attendee_answer.booking_row_id
          WHERE attendee_answer.attendee_id IN (${idSlots})
            AND attendee_answer.unit_index >= line.quantity
          GROUP BY attendee_answer.attendee_id`,
    ),
  );

export type ConfirmedAnswer = [id: number, stringId: number];

/** Delete each confirmed answer that is still hidden and unchanged, and its
 * original. Match both conditions again inside the batch. */
export const deleteHiddenLineAnswers = async (
  attendeeId: number,
  answers: readonly ConfirmedAnswer[],
): Promise<number> => {
  const selected = sql`attendee_answer.attendee_id = ${attendeeId}
    AND (attendee_answer.id, attendee_answer.string_id) IN (VALUES ${sqlRows(answers)})
    AND attendee_answer.unit_index >= (
      SELECT line.quantity FROM listing_attendees AS line
       WHERE line.id = attendee_answer.booking_row_id)`;
  const [, deleted] = await executeBatchWithResults([
    sql`DELETE FROM answers_at_booking
      WHERE attendee_id = ${attendeeId} AND (booking_row_id, question_id, unit_index) IN (
        SELECT booking_row_id, question_id, unit_index FROM attendee_answers AS attendee_answer
        WHERE ${selected}
      )`,
    sql`DELETE FROM attendee_answers AS attendee_answer WHERE ${selected}`,
  ]);
  return requireValue(deleted, "Hidden answer delete has no result")
    .rowsAffected;
};
