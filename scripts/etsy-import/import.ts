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
  etsySourceMatches,
  linksWithExternalId,
  oneEtsySource,
  resolveCurrency,
  type SiteGateway,
  type SiteImage,
  type SiteLink,
  type SiteSource,
} from "#scripts/etsy-import/site.ts";
import type { EtsySnapshotRow } from "#scripts/etsy-import/snapshot.ts";
import { indexUnique } from "#scripts/etsy-import/unique.ts";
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
  const source = oneEtsySource(etsySourceMatches(sources));
  return source ?? (plan ? null : await gateway.createSource());
};

/** The Etsy links keyed by their external id. More than one link for one id
 *  is a conflict for the operator. */
const sourceLinks = async (
  gateway: SiteGateway,
  source: SiteSource | null,
): Promise<ReadonlyMap<string, SiteLink>> => {
  const links = source === null ? [] : await gateway.listLinks(source.id);
  const linked = linksWithExternalId(links);
  return indexUnique(
    linked,
    (link) => link.externalId,
    (_previous, next) =>
      `The Etsy source holds more than one link for ${next.externalId}.`,
  );
};

/** Run one import over the whole snapshot. A preflight fault stops every
 *  write. A row fault is recorded and the other rows continue. */
export const runImport = async ({
  fetch,
  gateway,
  options,
  rows,
}: ImportDeps): Promise<ImportReport> => {
  const catalog = await gateway.listListings();
  const currency = resolveCurrency(catalog.currency, options.currency);
  const siteOptions = { ...options, currency };
  const source = await etsySource(gateway, options.plan);
  const links = await sourceLinks(gateway, source);
  const loaded = await loadImages(gateway);
  const reports: RowReport[] = [];
  for (const row of rows) {
    // single-assignment-ignore: The reports accumulate in row order.
    reports.push(
      await importRow({
        gateway,
        images: loaded.images,
        links,
        listings: catalog.listings,
        options: siteOptions,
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
