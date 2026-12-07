// effects: pure
import { type SqlStatement, sql, sqlName } from "#db/sql.ts";

export const LEGACY_LISTING_ATTRIBUTE_LINKS = "listing_attribute_options";

/** Copy a source of listing and option IDs into the new link table. */
const copyListingLinks = (
  source: SqlStatement,
  listingId: SqlStatement,
  optionId: SqlStatement,
): SqlStatement =>
  sql`INSERT OR IGNORE INTO attribute_option_links (entity_type, entity_id, option_id)
       SELECT 'listing', ${listingId}, ${optionId} FROM ${source}`;

export const copyLegacyListingLinks = copyListingLinks(
  sqlName(LEGACY_LISTING_ATTRIBUTE_LINKS),
  sql`listing_id`,
  sql`option_id`,
);

// The backup writer quotes names and puts whole numbers in each pair.
const LEGACY_INSERT =
  /^INSERT INTO "listing_attribute_options" \("listing_id", "option_id"\) VALUES (?<pairs>\(-?\d+, -?\d+\)(?:, \(-?\d+, -?\d+\))*)\s*;$/;

/** Read the value pairs in a legacy archive insert. */
export const legacyListingLinkPairs = (statement: string): string => {
  const pairs = LEGACY_INSERT.exec(statement)?.groups?.pairs;
  if (pairs === undefined) {
    throw new Error("Backup has an invalid listing attribute option insert");
  }
  return pairs;
};

/** Use the same copy for an archive without a physical legacy table. */
export const restoreLegacyListingLinks = (pairs: SqlStatement): SqlStatement =>
  copyListingLinks(sql`(VALUES ${pairs})`, sql`column1`, sql`column2`);
