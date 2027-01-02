/**
 * We keep each built site's libsql URL and a **read-only** token, never its
 * DB_ENCRYPTION_KEY. That reads the site's unencrypted rows without ever being
 * able to decrypt its private data.
 *
 * Only plaintext columns are meaningful here. Anything stored encrypted is
 * unreadable without the per-site key we deliberately never hold.
 */

import { type Client, createClient } from "@libsql/client";
import { type ExecuteMethod, wrapExecute } from "#db/libsql-call.ts";
import { countDatabaseRoundTrip } from "#db/query-log.ts";
import type { BuiltSite } from "#features/built-sites/types.ts";
import { bracket } from "#fp";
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
  if (!creds.dbUrl) {
    return {
      error: apiFaultText(
        paramFault("database", "", "No database URL for this site"),
      ),
      ok: false,
    };
  }
  const withClient = bracket(
    () => siteDbApi.createClient(creds.dbUrl, creds.dbToken),
    (client) => client.close(),
  );
  try {
    return {
      ok: true,
      value: await withClient((client) => fn(childSiteReader(client))),
    };
  } catch (e) {
    return { error: (e as Error).message, ok: false };
  }
};
