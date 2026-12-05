import { sql } from "#db/sql.ts";
import { bareSchemaMigration } from "./define.ts";

/** Backfill booking-level `answers_at_booking` rows from stored
 *  `attendee_answers` for bookings made before `answers_at_booking` existed.
 *  Attendees that already hold a booking-level snapshot stay untouched. */
export default bareSchemaMigration(
  "2026-12-05_backfill_answers_at_booking",
  "Backfill booking-level answers_at_booking rows for attendees booked before the snapshot table existed.",
  async ({ getDb }) => {
    await getDb().execute(
      sql`INSERT INTO answers_at_booking
        (attendee_id, question_id, question_text, answer_id, answer_text,
         free_text, free_text_index, booking_row_id, unit_index, listing_id,
         parent_listing_id, package_group_id, start_at, answer_level)
      SELECT given.attendee_id,
        question.id,
        question.text,
        answer.id,
        answer.text,
        CASE WHEN answer.id IS NULL THEN string.encrypted_text ELSE NULL END,
        CASE WHEN answer.id IS NULL THEN string.text_index ELSE NULL END,
        NULL,
        0,
        0,
        0,
        0,
        NULL,
        question.answer_level
      FROM attendee_answers AS given
      LEFT JOIN answers AS answer ON answer.id = given.answer_id
      INNER JOIN questions AS question
        ON question.id = COALESCE(given.question_id, answer.question_id)
      LEFT JOIN strings AS string ON string.id = given.string_id
      WHERE given.booking_row_id IS NULL
        AND (answer.id IS NOT NULL OR string.id IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM answers_at_booking AS existing
          WHERE existing.attendee_id = given.attendee_id
            AND existing.booking_row_id IS NULL
        )
      ORDER BY given.id
      ON CONFLICT DO NOTHING`,
    );
  },
);
