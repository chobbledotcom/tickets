// effects: pure
import { valued } from "#db/select/expression.ts";
import { sql } from "#db/sql.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

export const VERSION_QUERY = sql`SELECT value FROM settings WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}`;

/** Before the first write, the version row is absent. URLs use text. */
export const STORED_VERSION_TEXT = sql`COALESCE((${VERSION_QUERY}), '0')`;
export const STORED_VERSION = valued<number>(
  sql`CAST(${STORED_VERSION_TEXT} AS INTEGER)`,
);
