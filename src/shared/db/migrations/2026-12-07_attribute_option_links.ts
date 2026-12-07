import { executeBatch } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { schemaMigration } from "./define.ts";

/**
 * A selected option used to belong to a listing and nothing else. A link now
 * names the kind of record that selected the option and which one, so any
 * record can select options. Each attribute also gets a scope: the kinds of
 * record that it is offered to.
 *
 * The copy can run again. The unique index is in place before the copy, so a
 * run that stopped between the copy and the drop adds no second row.
 */
export default schemaMigration(
  "2026-12-07_attribute_option_links",
  "Give each attribute a scope, and move the options that listings selected from listing_attribute_options to attribute_option_links. Each attribute that exists keeps the listing scope. The new table holds no encrypted data.",
  {
    absentTables: ["listing_attribute_options"],
    columns: { attributes: ["scope"] },
    indexes: [
      "idx_attribute_option_links_option",
      "idx_attribute_option_links_unique",
    ],
    newTables: ["attribute_option_links"],
  },
  async ({ tableExists }) => {
    if (!(await tableExists("listing_attribute_options"))) return;
    await executeBatch([
      sql`INSERT OR IGNORE INTO attribute_option_links (entity_type, entity_id, option_id)
            SELECT 'listing', listing_id, option_id FROM listing_attribute_options`,
      sql`DROP TABLE listing_attribute_options`,
    ]);
  },
);
