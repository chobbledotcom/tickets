/**
 * The answers a booking gave, kept beside the answers as they are now.
 *
 * A booking copies the questions asked once per booking and each line answer
 * into `answers_at_booking`. Admin edits change `attendee_answers` only. The
 * copy holds ciphertext, so the webhook can write it without the owner key.
 */

import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import {
  type AttendeeCreationWork,
  attendeeByToken,
} from "#db/attendees/create-batch.ts";
import { queryAll } from "#db/client.ts";
import { pickedColumns } from "#db/picked-columns.ts";
import type { BookedAnswer } from "#db/question-types.ts";
import {
  type OwnerKeyReader,
  ownerAnswerText,
} from "#db/questions/attendee-answers/owner-text.ts";
import {
  type AttendeeAnswerSet,
  bindPreparedSaveToAttendee,
  bookedAnswerSaveStatements,
  type PreparedAnswerSave,
  prepareAttendeeAnswerSave,
  saveAttendeeAnswersTx,
} from "#db/questions/attendee-answers/save.ts";
import { tableNode } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type SqlSlot,
  type SqlStatement,
  sql,
  sqlList,
  sqlRows,
} from "#db/sql.ts";
import { mapParallel } from "#fp";

/** Save the booking's questions and the answers on its lines. `attendee` is
 * a known attendee id or the token subquery of the booking batch. */
const recordAnswersStatement = (
  attendee: SqlSlot,
  listingIds: number[],
  recordBlankLines = false,
): SqlStatement => sql`WITH booked(attendee_id, listing_id) AS (
      VALUES ${sqlRows(listingIds.map((listingId) => [attendee, listingId]))}
    ), assigned AS (
      SELECT DISTINCT booked.attendee_id, booked.listing_id, question.id AS question_id
      FROM booked
      INNER JOIN questions AS question
        ON question.assign_all = 1 OR question.id IN (
          SELECT listingQuestion.question_id FROM listing_questions AS listingQuestion
          WHERE listingQuestion.listing_id = booked.listing_id)
    ), asked AS (
      SELECT DISTINCT assigned.attendee_id, assigned.question_id
      FROM assigned
      INNER JOIN questions AS question ON question.id = assigned.question_id
      WHERE question.answer_level = 'booking' AND (question.display_type = 'free_text'
        OR EXISTS (SELECT 1 FROM answers AS offered
          WHERE offered.question_id = question.id AND offered.active = 1)
        OR EXISTS (SELECT 1 FROM attendee_answers AS given
          WHERE given.attendee_id = assigned.attendee_id AND given.question_id = question.id
            AND given.booking_row_id IS NULL))
    ), original AS (
      SELECT asked.attendee_id, asked.question_id, given.answer_id, given.string_id,
        NULL AS booking_row_id, 0 AS listing_id,
        0 AS parent_listing_id, 0 AS package_group_id, NULL AS start_at
      FROM asked
      LEFT JOIN attendee_answers AS given
        ON given.attendee_id = asked.attendee_id AND given.question_id = asked.question_id
        AND given.booking_row_id IS NULL
      UNION ALL
      SELECT given.attendee_id, given.question_id, given.answer_id, given.string_id,
        line.id, line.listing_id,
        line.parent_listing_id, line.package_group_id, line.start_at
      FROM attendee_answers AS given
      INNER JOIN listing_attendees AS line ON line.id = given.booking_row_id
      INNER JOIN booked ON booked.attendee_id = given.attendee_id
        AND booked.listing_id = line.listing_id
      UNION ALL
      SELECT line.attendee_id, assigned.question_id, NULL, NULL,
        line.id, line.listing_id, line.parent_listing_id, line.package_group_id, line.start_at
      FROM listing_attendees AS line
      INNER JOIN assigned ON assigned.attendee_id = line.attendee_id
        AND assigned.listing_id = line.listing_id
      INNER JOIN questions AS question ON question.id = assigned.question_id
      WHERE ${Number(recordBlankLines)} = 1 AND line.quantity > 0
        AND question.answer_level = 'listing'
        AND NOT EXISTS (
          SELECT 1 FROM attendee_answers AS given
          WHERE given.attendee_id = line.attendee_id AND given.booking_row_id = line.id
            AND given.question_id = assigned.question_id)
    )
    INSERT INTO answers_at_booking
      (attendee_id, question_id, question_text, answer_id, answer_text,
       free_text, free_text_index, booking_row_id, listing_id,
       parent_listing_id, package_group_id, start_at, answer_level)
    SELECT original.attendee_id, question.id, question.text, answer.id, answer.text,
      string.encrypted_text, string.text_index, original.booking_row_id,
      original.listing_id, original.parent_listing_id, original.package_group_id,
      original.start_at, question.answer_level
    FROM original
    INNER JOIN questions AS question ON question.id = original.question_id
    LEFT JOIN answers AS answer ON answer.id = original.answer_id
    LEFT JOIN strings AS string ON string.id = original.string_id
    WHERE true
    ON CONFLICT DO NOTHING`;

/** The answers a reservation boundary rides with its booking batch: the answer
 * save plus the answers-at-booking record, with the attendee resolved from the
 * batch's own ticket token. The boundary runs these after the booking rows, so
 * a failing answers write rolls the whole reservation back.
 *
 * `listingIds` are the lines the reservation books; `prepared` comes from
 * `prepareAttendeeAnswerSave`, keyed by one placeholder attendee.
 */
export const bookedAnswersTail =
  (
    prepared: PreparedAnswerSave,
    listingIds: number[],
  ): ((tokenIndex: string) => SqlStatement[]) =>
  (tokenIndex) => [
    ...bookedAnswerSaveStatements(prepared, tokenIndex),
    recordAnswersStatement(attendeeByToken(tokenIndex), listingIds),
  ];

/** The answer write for one attendee that an admin creates. It rides the
 * create transaction: the answer save, then the answers-at-booking record. A
 * failing answers write rolls the booking back. The save is prepared before
 * the transaction opens. With no answers the save is skipped, but the record
 * still keeps the questions the booking was asked. */
export const answersCreationWork = async (
  answers: AttendeeAnswerSet | null,
  listingIds: number[],
): Promise<AttendeeCreationWork> => {
  const prepared = await prepareAttendeeAnswerSave(
    new Map(answers === null ? [] : [[0, answers]]),
  );
  return async (tx, attendeeId) => {
    await saveAttendeeAnswersTx(
      tx,
      bindPreparedSaveToAttendee(prepared, attendeeId),
      [recordAnswersStatement(attendeeId, listingIds, true)],
    );
  };
};

/** Each question that an attendee with a record was asked at booking or
 * answers now, joined to both answers. Only an attendee with a record has
 * rows, so a booking from before the record existed shows no changes. */
const comparedAnswers = (
  attendeeIds: readonly number[],
  columns: SqlStatement,
  where: SqlStatement,
): SqlStatement =>
  sql`WITH recorded AS (
      SELECT DISTINCT attendee_id FROM answers_at_booking
      WHERE attendee_id IN (${sqlList(attendeeIds)}) AND booking_row_id IS NULL
    ), pair AS (
      SELECT booked.attendee_id, booked.question_id FROM answers_at_booking AS booked
      INNER JOIN recorded ON recorded.attendee_id = booked.attendee_id
      WHERE booked.booking_row_id IS NULL
      UNION
      SELECT given.attendee_id, given.question_id FROM attendee_answers AS given
      INNER JOIN recorded ON recorded.attendee_id = given.attendee_id
      WHERE given.booking_row_id IS NULL
    )
    SELECT ${columns}
    FROM pair
    LEFT JOIN answers_at_booking AS booked
      ON booked.attendee_id = pair.attendee_id AND booked.question_id = pair.question_id
      AND booked.booking_row_id IS NULL
    LEFT JOIN attendee_answers AS given
      ON given.attendee_id = pair.attendee_id AND given.question_id = pair.question_id
      AND given.booking_row_id IS NULL
    LEFT JOIN answers AS givenChoice ON givenChoice.id = given.answer_id
    LEFT JOIN answers AS bookedChoice ON bookedChoice.id = booked.answer_id
    LEFT JOIN strings AS givenString ON givenString.id = given.string_id
    LEFT JOIN questions AS question ON question.id = pair.question_id
    ${where}`;

/** An answer counts as changed when the question still exists and its answer
 * is not the one the booking gave. Free text compares by its one-way index. */
const CHANGED = sql`(question.id IS NOT NULL AND (
    booked.answer_id IS NOT given.answer_id
    OR booked.free_text_index IS NOT givenString.text_index))`;

/** The attendees with at least one booking or listing answer changed since
 * booking. A listing answer counts on a booked row only: a removed row keeps
 * its original answer, which is no change. */
export const attendeesWithChangedAnswers = async (
  attendeeIds: number[],
): Promise<Set<number>> =>
  new Set(
    (attendeeIds.length === 0
      ? []
      : await queryAll<{ attendee_id: number }>(
          sql`${comparedAnswers(
            attendeeIds,
            sql`DISTINCT pair.attendee_id`,
            sql`WHERE ${CHANGED}`,
          )}
          UNION SELECT booked.attendee_id
          FROM answers_at_booking AS booked
          INNER JOIN listing_attendees AS line
            ON line.id = booked.booking_row_id
            AND line.attendee_id = booked.attendee_id
          INNER JOIN questions AS question ON question.id = booked.question_id
          LEFT JOIN attendee_answers AS given
            ON given.attendee_id = booked.attendee_id
            AND given.booking_row_id = booked.booking_row_id
            AND given.question_id = booked.question_id
          LEFT JOIN strings AS givenString ON givenString.id = given.string_id
          WHERE booked.attendee_id IN (${sqlList(attendeeIds)})
            AND booked.free_text_index IS NOT givenString.text_index`,
        )
    ).map((row) => row.attendee_id),
  );

type ComparedRow = {
  question_id: number;
  question_text: string | null;
  booked_question_text: string | null;
  booked_answer_text: string | null;
  booked_free_text: OwnerKeyEncrypted | null;
  answer_text: string | null;
  free_text: OwnerKeyEncrypted | null;
  changed: number;
  changes_price: number;
};

const orNull = <Stored extends string, T>(
  value: Stored | null,
  read: (value: Stored) => Promise<T>,
): Promise<T | null> => (value === null ? Promise.resolve(null) : read(value));

type ComparedTextRow = Pick<
  ComparedRow,
  | "booked_free_text"
  | "booked_question_text"
  | "changed"
  | "free_text"
  | "question_id"
  | "question_text"
>;

/** The free texts, question words and change flag of a booking or line row. */
const comparedTexts = async (
  row: ComparedTextRow,
  readFreeText: ReturnType<typeof ownerAnswerText>,
) => ({
  answer: await orNull(row.free_text, readFreeText),
  answerAtBooking: await orNull(row.booked_free_text, readFreeText),
  askedAs: row.booked_question_text,
  changed: row.changed === 1,
  question: row.question_text,
  questionId: row.question_id,
});

/** The texts of a compared row, each read straight from its column, so the
 * client decodes each one through the codec of that column. */
const COMPARED_TEXT_COLUMNS = (() => {
  const booked = tableNode(tables.answers_at_booking, "booked");
  return {
    booked_free_text: booked.freeText,
    booked_question_text: booked.questionText,
    free_text: tableNode(tables.strings, "givenString").encryptedText,
    question_text: tableNode(tables.questions, "question").text,
  };
})();

const COMPARED_TEXTS = pickedColumns({
  ...COMPARED_TEXT_COLUMNS,
  answer_text: tableNode(tables.answers, "givenChoice").text,
  booked_answer_text: tableNode(tables.answers_at_booking, "booked").answerText,
});

/** One attendee's answers now and at booking, in question order, with the
 * deleted questions last. Empty when the attendee has no record. The key is
 * fetched only when there is free text to read. */
export async function getBookedAnswers(
  attendeeId: number,
  privateKey: OwnerKeyReader,
): Promise<BookedAnswer[]> {
  const readFreeText = ownerAnswerText(privateKey);
  const rows = await queryAll<ComparedRow>(
    COMPARED_TEXTS.decoded(
      comparedAnswers(
        [attendeeId],
        sql`pair.question_id, ${COMPARED_TEXTS.list}, ${CHANGED} AS changed,
      (bookedChoice.modifier_id IS NOT NULL OR givenChoice.modifier_id IS NOT NULL) AS changes_price`,
        sql`ORDER BY question.id IS NULL, question.sort_order, pair.question_id`,
      ),
    ),
  );
  return mapParallel(async (row: ComparedRow): Promise<BookedAnswer> => {
    const texts = await comparedTexts(row, readFreeText);
    return {
      ...texts,
      answer: row.answer_text ?? texts.answer,
      answerAtBooking: row.booked_answer_text ?? texts.answerAtBooking,
      changesPrice: row.changes_price === 1,
    };
  })(rows);
}
