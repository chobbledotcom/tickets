// effects: pure
import { sql, sqlLiteral } from "#db/sql.ts";

export const CONTENT_REVISION_KEY = "content_revision";

export const INSTALL_CONTENT_REVISION = sql`INSERT OR IGNORE INTO settings (key, value)
  VALUES (${sqlLiteral(CONTENT_REVISION_KEY)}, json_array(hex(randomblob(16)), 0))`;

/** The token prevents two stamps in one transaction or a collision after restore. */
export const advanceContentRevision = (token: string, singleWrite: boolean) =>
  sql`UPDATE settings SET value = json_array(${token}, json_extract(value, '$[1]') + 1)
    WHERE key = ${CONTENT_REVISION_KEY} AND json_extract(value, '$[0]') <> ${token}
    ${singleWrite ? sql`AND changes() <> 0` : sql``}`;
