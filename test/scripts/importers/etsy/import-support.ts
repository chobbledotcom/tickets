/** The site and snapshot fixtures the Etsy import tests share. */

import type { ImportOptions } from "#scripts/importers/etsy/flags.ts";
import { runImport } from "#scripts/importers/etsy/listings.ts";
import type { ImportReport } from "#scripts/importers/etsy/report.ts";
import type { EtsySnapshotRow } from "#scripts/importers/etsy/snapshot.ts";
import {
  type ApiCall,
  callBody,
  type Routes,
  scriptedTransport,
} from "./transport-support.ts";

export type ItemRef = {
  item_id: number;
  item_type: "group" | "listing" | "news" | "page";
};

export type SourceRow = {
  created: string;
  id: number;
  name: string;
  url_pattern: string;
};

export type LinkRow = {
  created: string;
  external_id: string | null;
  id: number;
  link_id: number;
  link_type: string;
  source_id: number;
  url: string | null;
};

export type ListingRow = {
  group_ids: number[];
  id: number;
  name: string;
  slug: string;
};

export type ImageRow = {
  alt_text: string;
  id: number;
  items: ItemRef[];
  name: string;
  thumb_url: string;
  url: string;
};

export const sourceRow = (id = 2): SourceRow => ({
  created: "2026-01-01T00:00:00.000Z",
  id,
  name: "Etsy",
  url_pattern: "https://www.etsy.com/listing/{external_id}",
});

export const linkRow = (
  externalId: string | null,
  linkId: number,
  linkType = "listing",
): LinkRow => ({
  created: "2026-01-01T00:00:00.000Z",
  external_id: externalId,
  id: linkId + 100,
  link_id: linkId,
  link_type: linkType,
  source_id: 2,
  url: null,
});

export const listingRow = (id: number, name: string): ListingRow => ({
  group_ids: [],
  id,
  name,
  slug: `listing-${id}`,
});

export const imageRow = (
  id: number,
  name: string,
  items: ItemRef[],
): ImageRow => ({
  alt_text: "",
  id,
  items,
  name,
  thumb_url: "https://example/thumb",
  url: "https://example/full",
});

export type SiteState = {
  readonly currency: string | null;
  readonly images: readonly ImageRow[];
  readonly links: readonly LinkRow[];
  readonly listings: readonly ListingRow[];
  readonly sources: readonly SourceRow[];
};

export const stateOf = (overrides: Partial<SiteState> = {}): SiteState => ({
  currency: "GBP",
  images: [],
  links: [],
  listings: [],
  sources: [],
  ...overrides,
});

export const existingState = (overrides: Partial<SiteState> = {}): SiteState =>
  stateOf({
    listings: [listingRow(9, "Organic Face Cream")],
    sources: [sourceRow()],
    ...overrides,
  });

export const optionsOf = (
  overrides: Partial<ImportOptions> = {},
): ImportOptions => ({
  command: "import",
  currency: "GBP",
  fuzzy: true,
  imageLimit: 1,
  links: new Map(),
  minScore: 0.7,
  plan: false,
  snapshot: "snapshot.json",
  ...overrides,
});

export const rowOf = (
  overrides: Partial<EtsySnapshotRow> = {},
): EtsySnapshotRow => ({
  description: "A calm box",
  id: "111",
  images: [],
  listedOn: null,
  price: { amount: 12.5, currency: "GBP" },
  reviewCount: 0,
  salePrice: null,
  title: "Organic Face Cream | Handmade",
  url: null,
  ...overrides,
});

export const usdRow = () => rowOf({ price: { amount: 12.5, currency: "USD" } });

export const noFetch = (() => {
  throw new Error("The importer fetched an image when it should not.");
}) as typeof fetch;

export const siteRoutes = (site: SiteState): Routes => ({
  "GET /api/admin/external-sources": () => ({
    "external-sources": site.sources,
  }),
  "GET /api/admin/external-sources/2/links": () => ({ links: site.links }),
  "GET /api/admin/images": () => ({ images: site.images }),
  "GET /api/admin/listings": () => ({
    ...(site.currency === null ? {} : { currency: site.currency }),
    listings: site.listings,
  }),
  "POST /api/admin/external-sources": () => ({ source: sourceRow() }),
  "POST /api/admin/external-sources/2/links": () => ({
    link: linkRow("111", 100),
  }),
  "POST /api/admin/images": () => ({
    image: imageRow(7, "etsy-111-1", []),
  }),
  "POST /api/admin/listings": () => ({
    listing: listingRow(100, "Organic Face Cream"),
  }),
  "PUT /api/admin/images/7": () => ({ image: imageRow(7, "etsy-111-1", []) }),
  "PUT /api/admin/images/50": () => ({ image: imageRow(50, "etsy-111-1", []) }),
  "PUT /api/admin/listings/9": () => ({
    listing: listingRow(9, "Organic Face Cream"),
  }),
});

export const run = async (
  site: SiteState,
  options: ImportOptions = optionsOf(),
  rows: EtsySnapshotRow[] = [rowOf()],
  request: typeof fetch = noFetch,
  overrides: Routes = {},
) => {
  const { calls, transport } = scriptedTransport({
    ...siteRoutes(site),
    ...overrides,
  });
  const report = await runImport({ fetch: request, options, rows, transport });
  return { calls, report };
};

export const onlyRow = (report: ImportReport) => {
  const [row] = report.rows;
  if (row === undefined) throw new Error("The report has no row.");
  return row;
};

/** The body of the one listing update. */
export const listingUpdate = (calls: readonly ApiCall[]): unknown =>
  callBody(calls, "PUT /api/admin/listings/9");

/** A run with the one manual link from Etsy id 111 to listing 9. */
export const manualRun = (rows: EtsySnapshotRow[] = [rowOf()]) =>
  run(existingState(), optionsOf({ links: new Map([["111", 9]]) }), rows);

/** The refusal of a promise, as text, or "null" when it fulfilled. */
export const refusalOf = async (action: Promise<unknown>): Promise<string> => {
  const error = await action.then(
    () => null,
    (cause: unknown) => cause,
  );
  return String(error);
};
