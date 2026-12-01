/** The preflight and loop of one Etsy listing import. */

import type { ImportOptions } from "#scripts/etsy-import/flags.ts";
import {
  type ImportReport,
  type RowReport,
  summarize,
} from "#scripts/etsy-import/report.ts";
import { importRow } from "#scripts/etsy-import/row.ts";
import {
  ETSY_SOURCE_NAME,
  type SiteGateway,
  type SiteImage,
  type SiteSource,
} from "#scripts/etsy-import/site.ts";
import type { EtsySnapshotRow } from "#scripts/etsy-import/snapshot.ts";
import { AdminApiError } from "#shared/admin-api-client.ts";

/** The site and network handles one import uses. */
export type ImportDeps = {
  readonly fetch: typeof fetch;
  readonly gateway: SiteGateway;
  readonly options: ImportOptions;
  readonly rows: readonly EtsySnapshotRow[];
};

/** Read the image library. Image storage is optional, so a site without it
 *  still imports listings. */
const loadImages = async (
  gateway: SiteGateway,
): Promise<{ readonly error: string | null; readonly images: SiteImage[] }> => {
  try {
    return { error: null, images: await gateway.listImages() };
  } catch (error) {
    if (
      error instanceof AdminApiError &&
      (error.status === 403 || error.status === 404)
    ) {
      return {
        error:
          "The site does not serve the image library. Images were skipped.",
        images: [],
      };
    }
    throw error;
  }
};

/** The one Etsy source, created in a real run when it is absent. */
const etsySource = async (
  gateway: SiteGateway,
  plan: boolean,
): Promise<SiteSource | null> => {
  const sources = await gateway.listSources();
  const matches = sources.filter((source) => source.name === ETSY_SOURCE_NAME);
  if (matches.length > 1) {
    throw new Error(
      "The site has more than one Etsy source. Keep one and delete the others.",
    );
  }
  return matches[0] ?? (plan ? null : await gateway.createSource());
};

/** Run one import over the whole snapshot. A preflight fault stops every
 *  write. A row fault is recorded and the other rows continue. */
export const runImport = async ({
  fetch,
  gateway,
  options,
  rows,
}: ImportDeps): Promise<ImportReport> => {
  const listings = await gateway.listListings();
  const source = await etsySource(gateway, options.plan);
  const loaded = await loadImages(gateway);
  const reports: RowReport[] = [];
  for (const row of rows) {
    reports.push(
      await importRow({
        gateway,
        images: loaded.images,
        listings,
        options,
        request: fetch,
        row,
        source,
      }),
    );
  }
  return {
    imageError: loaded.error,
    plan: options.plan,
    rows: reports,
    source: ETSY_SOURCE_NAME,
    summary: summarize(reports),
  };
};
