// effects: pure
import { sql, sqlLiteral } from "#db/sql.ts";

export const CONTENT_REVISION_KEY = "content_revision";

export const DELETE_CONTENT_REVISION = sql`DELETE FROM settings WHERE key = ${CONTENT_REVISION_KEY}`;

export const INSTALL_CONTENT_REVISION = sql`INSERT OR IGNORE INTO settings (key, value)
  VALUES (${sqlLiteral(CONTENT_REVISION_KEY)}, hex(randomblob(16)))`;

/** The token prevents two stamps in one transaction or a collision after restore. */
export const advanceContentRevision = (token: string, singleWrite: boolean) =>
  sql`UPDATE settings SET value = ${token}
    WHERE key = ${CONTENT_REVISION_KEY} AND value <> ${token}
    ${singleWrite ? sql`AND changes() <> 0` : sql``}`;
