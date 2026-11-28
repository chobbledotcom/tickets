import { sql } from "#db/sql.ts";
import { schemaMigration } from "./define.ts";

export default schemaMigration(
  "2026-11-28_drop_checkout_pending_answers",
  "Drop the unused checkout answer table. Answers are sealed with the order.",
  { absentTables: ["checkout_pending_answers"] },
  async ({ getDb }) => {
    await getDb().execute(sql`DROP TABLE IF EXISTS checkout_pending_answers`);
  },
);
