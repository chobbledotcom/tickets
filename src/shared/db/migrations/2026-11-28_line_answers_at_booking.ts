import { sql, sqlName } from "#db/sql.ts";
import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-11-28_line_answers_at_booking",
  "Keep the original encrypted answer for each answered booking line and ticket. Existing records still apply to the whole booking.",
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
    },
    indexes: [
      "idx_answers_at_booking_unique",
      "idx_line_answers_at_booking_unique",
    ],
  },
  // The old unique index would refuse a second answer to the same question
  // on another line. Only booking-level originals still use that identity.
  async ({ getDb, syncIndexes }) => {
    await getDb().execute(
      sql`DROP INDEX IF EXISTS ${sqlName("idx_answers_at_booking_unique")}`,
    );
    await syncIndexes();
  },
);
