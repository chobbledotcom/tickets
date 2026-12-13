/**
 * We keep each built site's libsql URL and a **read-only** token, never its
 * DB_ENCRYPTION_KEY. That reads the site's unencrypted rows without ever being
 * able to decrypt its private data.
 *
 * Only plaintext columns are meaningful here. Anything stored encrypted is
 * unreadable without the per-site key we deliberately never hold.
 */

import { type Client, createClient } from "@libsql/client";
import type { BuiltSite } from "#db/built-sites/types.ts";
import { type ExecuteMethod, wrapExecute } from "#db/libsql-call.ts";
import { countDatabaseRoundTrip } from "#db/query-log.ts";
import { sql } from "#db/sql.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import type { Result } from "#shared/result.ts";

/** Credentials needed to open a read-only connection to a site's database. */
export type SiteDbCredentials = Pick<BuiltSite, "dbUrl" | "dbToken">;
export type SiteDbReader = { execute: ExecuteMethod };

const childSiteReader = (client: Client): SiteDbReader => ({
  execute: wrapExecute(client, (_statement, execute) => {
    countDatabaseRoundTrip("child site statement");
    return execute();
  }),
});

/** Stubbable client factory so tests can inject an in-memory database. */
export const siteDbApi = {
  createClient: (url: string, authToken: string): Client =>
    createClient({ authToken, url }),
};

/** Do we hold both a URL and a read-only token for this site's database? */
export const hasSiteDbCredentials = (creds: SiteDbCredentials): boolean =>
  Boolean(creds.dbUrl && creds.dbToken);

/**
 * Open a connection to a site's database with its read-only keys, run `fn`, and
 * always close the connection. Connection/query errors are caught and returned
 * as `{ ok: false }` rather than thrown, so a parent host stays up even when a
 * child site's database is unreachable.
 */
export const withSiteDb = async <T>(
  creds: SiteDbCredentials,
  fn: (client: SiteDbReader) => Promise<T>,
): Promise<Result<T>> => {
  if (!creds.dbUrl)
    return {
      error: apiFaultText(
        paramFault("database", "", "No database URL for this site"),
      ),
      ok: false,
    };
  // Close on both success and failure paths instead of `finally`. The catch
  // always returns without rethrowing, so `finally` adds an unreachable
  // exception-in-flight branch. `client` is undefined only when opening the
  // connection itself threw, hence the optional close.
  let client: Client | undefined;
  try {
    client = siteDbApi.createClient(creds.dbUrl, creds.dbToken);
    const value = await fn(childSiteReader(client));
    client.close();
    return { ok: true, value };
  } catch (e) {
    client?.close();
    return { error: (e as Error).message, ok: false };
  }
};

/**
 * Read a single plaintext value from a site's `settings` table. Resolves to
 * `null` when the key is absent, or `{ ok: false }` when the database cannot
 * be reached. Encrypted settings come back as ciphertext and are not useful
 * here.
 */
export const readSiteSetting = (
  creds: SiteDbCredentials,
  key: string,
): Promise<Result<string | null>> =>
  withSiteDb(creds, async (client) => {
    const result = await client.execute(
      sql`SELECT value FROM settings WHERE key = ${key}`,
    );
    const row = result.rows[0];
    return row ? (row.value as string) : null;
  });
