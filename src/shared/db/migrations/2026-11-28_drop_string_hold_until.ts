import { queryAllPrimary } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { bareSchemaMigration } from "./define.ts";

export default bareSchemaMigration(
  "2026-11-28_drop_string_hold_until",
  "Remove the unused string hold column so backups match the current schema.",
  async ({ getDb }) => {
    const columns = await queryAllPrimary(
      sql`SELECT name FROM pragma_table_info('strings') WHERE name = 'hold_until'`,
    );
    if (columns.length > 0) {
      await getDb().execute(sql`ALTER TABLE strings DROP COLUMN hold_until`);
    }
  },
);
