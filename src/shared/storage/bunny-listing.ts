/** The Bunny CDN directory-listing call, on the shared API client. The caller
 *  filters and sorts the entries. This module only reads the directory. */

import * as v from "valibot";
import { defineApiClient, faultNamingError } from "#shared/api-client.ts";
import { type FetchResult, readFetchResult } from "#shared/fetch.ts";
import { requireSuccess } from "#shared/result.ts";
import { countExternalSubrequest } from "#shared/subrequest-budget.ts";

/** A refused listing: the place it named and the bare HTTP status. */
const refusedListingError = (response: FetchResult, where: string): string =>
  `${where} failed: HTTP ${response.status}`;

/** The Bunny CDN listing client: the base URL, the AccessKey header, and the
 * labeled subrequest count. */
const bunnyListingClient = (zoneName: string, zoneKey: string) =>
  defineApiClient({
    baseUrl: `https://storage.bunnycdn.com/${zoneName}`,
    fetchImpl: async (url, buildInit) => {
      countExternalSubrequest("storage directory listing");
      return readFetchResult(await fetch(url, buildInit()));
    },
    headers: () => ({ AccessKey: zoneKey }),
    parseError: refusedListingError,
    unreadableError: faultNamingError,
  });

/** One listing entry: an object per stored file or folder. The caller reads
 * the entry's fields by name. */
const ListingEntriesSchema = v.array(v.record(v.string(), v.unknown()));

/** List a Bunny CDN directory's entries. A folder with no objects yet (for
 *  example a site that has never been backed up) answers 404. Treat only
 *  that 404 as an empty directory, the way readDirSafe handles a missing
 *  directory. Other failures must surface, not read as an empty zone. */
export const listBunnyDir = async (
  zoneName: string,
  zoneKey: string,
  dir: string,
  label: string,
): Promise<Record<string, unknown>[]> =>
  requireSuccess(
    await bunnyListingClient(zoneName, zoneKey).request(
      `/${dir}`,
      {},
      ListingEntriesSchema,
      `Storage listing for ${label || "the zone root"}`,
      { notFound: [] },
    ),
  );
