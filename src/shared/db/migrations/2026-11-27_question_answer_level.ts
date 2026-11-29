import { sql, sqlName } from "#db/sql.ts";
import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-11-27_question_answer_level",
  "Let a free-text question ask once for each booking line, or once for each ticket of a line. Add answer_level to custom questions, the booking line and ticket to attendee answers, and the booking line and ticket to the original answers kept at booking. Existing questions and answers stay at booking level.",
  {
    columns: {
      answers_at_booking: [
        "booking_row_id",
        "unit_index",
        "listing_id",
        "parent_listing_id",
        "package_group_id",
        "start_at",
        "answer_level",
      ],
      attendee_answers: ["booking_row_id", "unit_index"],
      questions: ["answer_level"],
    },
    indexes: [
      "idx_answers_at_booking_unique",
      "idx_attendee_answers_booking_row_id",
      "idx_attendee_line_answers_unique",
      "idx_attendee_string_answers_unique",
      "idx_line_answers_at_booking_unique",
    ],
    triggers: ["trg_listing_attendees_answers_delete"],
  },
  // The one-answer-per-question indexes now cover booking answers only. The
  // index sync never changes an index that keeps its name, so drop the old
  // definitions and let the schema create the new ones.
  async ({ getDb, syncIndexes }) => {
    await getDb().execute(
      sql`DROP INDEX IF EXISTS ${sqlName("idx_attendee_string_answers_unique")}`,
    );
    await getDb().execute(
      sql`DROP INDEX IF EXISTS ${sqlName("idx_answers_at_booking_unique")}`,
    );
    await syncIndexes();
  },
);
