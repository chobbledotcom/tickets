/** Answers for tickets that a booking line no longer books. A line that loses
 * tickets keeps their answers, so the operator can raise the quantity again
 * or delete them. A hidden answer is a line, question and ticket that holds
 * a current answer, or an original answer whose current answer staff
 * cleared. */

import { executeBatchWithResults } from "#db/client.ts";
import { projectPageRows, readPage } from "#db/fill-together.ts";
import type { ReadByIds } from "#db/rows-for-ids.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  sqlName,
  sqlRows,
  typedSql,
} from "#db/sql.ts";
import { mapBy, sumOf } from "#fp";

type HiddenCountRow = { attendee_id: number; hidden: number };

const hiddenCountStatement = (attendeeIds: readonly number[]) => {
  const idSlots = sqlList(attendeeIds);
  return typedSql<RowsStatement<HiddenCountRow>>(
    sql`WITH answer AS (
            SELECT attendee_id, booking_row_id, question_id, unit_index
            FROM attendee_answers
            WHERE attendee_id IN (${idSlots}) AND booking_row_id IS NOT NULL
            UNION
            SELECT attendee_id, booking_row_id, question_id, unit_index
            FROM answers_at_booking
            WHERE attendee_id IN (${idSlots}) AND booking_row_id IS NOT NULL
              AND free_text IS NOT NULL
          )
          SELECT answer.attendee_id, COUNT(*) AS hidden
          FROM answer
          INNER JOIN listing_attendees AS line
            ON line.id = answer.booking_row_id AND line.attendee_id = answer.attendee_id
          WHERE answer.unit_index >= line.quantity
          GROUP BY answer.attendee_id`,
  );
};

/** An attendee with no hidden answers has no entry. */
export const hiddenLineCountsPart = (attendeeIds: readonly number[]) =>
  projectPageRows(
    attendeeIds.length ? hiddenCountStatement(attendeeIds) : null,
    mapBy("attendee_id", (row: HiddenCountRow) => row.hidden),
  );

export const countHiddenLineAnswers: ReadByIds<number> = async (
  attendeeIds,
) => {
  const { counts } = await readPage({
    counts: hiddenLineCountsPart(attendeeIds),
  });
  return counts;
};

/** A hidden answer that the operator confirmed, and the text that its current
 * answer had then. The text is null when only the original was left. */
export type ConfirmedAnswer = [
  bookingRowId: number,
  questionId: number,
  unitIndex: number,
  stringId: number | null,
];

/** Delete each confirmed answer that is still hidden and unchanged, and its
 * original. Each statement matches both conditions again inside the batch.
 * The originals go first, because the check reads the current answers.
 * Gives the number of stored rows that the delete removed. */
export const deleteHiddenLineAnswers = async (
  attendeeId: number,
  answers: readonly ConfirmedAnswer[],
): Promise<number> => {
  const deleteFrom = (
    table: "answers_at_booking" | "attendee_answers",
  ): SqlStatement =>
    sql`WITH confirmed(booking_row_id, question_id, unit_index, string_id) AS (
        VALUES ${sqlRows(answers)}
      ), unchanged AS (
        SELECT confirmed.booking_row_id, confirmed.question_id, confirmed.unit_index
        FROM confirmed
        INNER JOIN listing_attendees AS line
          ON line.id = confirmed.booking_row_id AND line.attendee_id = ${attendeeId}
        WHERE confirmed.unit_index >= line.quantity
          AND confirmed.string_id IS (
            SELECT given.string_id FROM attendee_answers AS given
            WHERE given.attendee_id = ${attendeeId}
              AND given.booking_row_id = confirmed.booking_row_id
              AND given.question_id = confirmed.question_id
              AND given.unit_index = confirmed.unit_index)
      )
      DELETE FROM ${sqlName(table)}
      WHERE attendee_id = ${attendeeId} AND booking_row_id IS NOT NULL
        AND (booking_row_id, question_id, unit_index) IN (
          SELECT booking_row_id, question_id, unit_index FROM unchanged)`;
  return sumOf((result: { rowsAffected: number }) => result.rowsAffected)(
    await executeBatchWithResults([
      deleteFrom("answers_at_booking"),
      deleteFrom("attendee_answers"),
    ]),
  );
};
