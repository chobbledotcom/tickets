/** The site side of the Etsy import: the source, link, image, and listing
 *  lookups, and the fresh-read transport.
 */

import * as v from "valibot";
import {
  AdminApiError,
  type AdminApiTransport,
  adminApiCustomRoute,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ExternalSourceLinkRowSchema } from "#shared/admin-api-external-sources.ts";
import type { ItemRefSchema } from "#shared/admin-api-item-links.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";

type ItemRef = v.InferOutput<typeof ItemRefSchema>;

/** The source name and address pattern the importer owns. */
export const ETSY_SOURCE_NAME = "Etsy";
export const ETSY_URL_PATTERN = "https://www.etsy.com/listing/{external_id}";

export type SiteListing = {
  readonly groupIds: readonly number[];
  readonly id: number;
  readonly name: string;
};
/** The site's listings and the one currency the site stores prices in. The
 *  currency is null on a site that does not answer with it. */
export type SiteListings = {
  readonly currency: string | null;
  readonly listings: readonly SiteListing[];
};
export type SiteSource = {
  readonly id: number;
  readonly name: string;
  readonly urlPattern: string;
};
export type SiteImage = {
  readonly id: number;
  readonly items: readonly ItemRef[];
  readonly name: string;
};
export type SiteLink = {
  readonly externalId: string | null;
  readonly linkId: number;
  readonly linkType: string;
  readonly sourceName: string;
};
export type EtsyListingLink = {
  readonly etsyId: string;
  readonly listingId: number;
};

export const listingClaimConflict = (
  listingId: number,
  etsyIds: readonly string[],
): string =>
  `Etsy links ${etsyIds.join(", ")} point at listing ${listingId}. Keep one.`;

/** The links that name an external id. */
export const linksWithExternalId = (
  links: readonly SiteLink[],
): (SiteLink & { externalId: string })[] =>
  links.filter(
    (link): link is SiteLink & { externalId: string } =>
      link.externalId !== null,
  );

/** Index items by one key. A repeated key is a conflict that names itself. */
const indexUnique = <T, K>(
  items: readonly T[],
  keyOf: (item: T) => K,
  conflict: (previous: T, next: T) => string,
): Map<K, T> => {
  const duplicate = [...Map.groupBy(items, keyOf).values()].find(
    (group) => group.length > 1,
  );
  if (duplicate !== undefined) {
    const previous = duplicate[0];
    const next = duplicate[1];
    if (previous !== undefined && next !== undefined) {
      throw new Error(conflict(previous, next));
    }
  }
  return new Map(items.map((item) => [keyOf(item), item]));
};

/** The Etsy listing links, with one Etsy id per listing and one listing per
 *  Etsy id. A repeated key either way is an operator conflict. */
export const etsyListingLinksOf = (
  links: readonly SiteLink[],
): EtsyListingLink[] => {
  const listingLinks = linksWithExternalId(links).filter(
    (link) => link.linkType === "listing",
  );
  indexUnique(
    listingLinks,
    (link) => link.linkId,
    (previous, next) =>
      listingClaimConflict(next.linkId, [previous.externalId, next.externalId]),
  );
  indexUnique(
    listingLinks,
    (link) => link.externalId,
    (previous, next) =>
      `Etsy id ${next.externalId} points at listings ${previous.linkId} and ${next.linkId}. Keep one.`,
  );
  return listingLinks.map((link) => ({
    etsyId: link.externalId,
    listingId: link.linkId,
  }));
};

/** The Etsy sources in one site's source list. */
export const etsySourceMatches = (
  sources: readonly SiteSource[],
): readonly SiteSource[] =>
  sources.filter((source) => source.name === ETSY_SOURCE_NAME);

/** The one Etsy source, or null. Several sources are an operator conflict. */
export const oneEtsySource = (
  sources: readonly SiteSource[],
): SiteSource | null => {
  if (sources.length > 1) {
    throw new Error(
      "The site has more than one Etsy source. Keep one and delete the others.",
    );
  }
  return sources[0] ?? null;
};

/** The id of one record the client just created. The answer wraps the row
 *  under the record's name. */
export const createRecordId = async (
  transport: AdminApiTransport,
  entry: AdminApiResource,
  body: unknown,
  envelope: string,
): Promise<number> => {
  const answer = await adminApiWrite(
    transport,
    entry,
    "create",
    undefined,
    body,
  );
  const created = (answer as Record<string, unknown>)[envelope];
  if (
    typeof created !== "object" ||
    created === null ||
    !("id" in created) ||
    typeof created.id !== "number"
  ) {
    throw new Error(`The ${entry.path} create answer has no ${envelope}.`);
  }
  return created.id;
};

/** The one Etsy source, or a refusal when the site has none. */
export const requiredEtsySource = (source: SiteSource | null): SiteSource => {
  if (source === null) throw new Error("The Etsy source is missing.");
  return source;
};

/** An override only supplies a currency that the site did not report. */
export const resolveCurrency = (
  siteCurrency: string | null,
  override: string | null,
): string => {
  if (siteCurrency !== null && override !== null && siteCurrency !== override) {
    throw new Error(
      `The site stores prices in ${siteCurrency}, not ${override}.`,
    );
  }
  const currency = override ?? siteCurrency;
  if (currency === null) {
    throw new Error(
      "The site did not name its currency. Pass --currency to set it.",
    );
  }
  return currency;
};

/** Add a unique query value to every GET. The Bunny CDN can serve a stale
 *  admin API read, and a stale read is what makes an import duplicate data. */
export const freshReads =
  (
    transport: AdminApiTransport,
    nonce: () => string = () => crypto.randomUUID(),
  ): AdminApiTransport =>
  (request) => {
    if (request.method !== "GET") return transport(request);
    const separator = request.path.includes("?") ? "&" : "?";
    return transport({
      ...request,
      path: `${request.path}${separator}_=${nonce()}`,
    });
  };

export const siteSources = async (
  transport: AdminApiTransport,
): Promise<SiteSource[]> =>
  (await adminApiList(transport, ADMIN_API_RESOURCES["external-sources"]))[
    "external-sources"
  ].map((source) => ({
    id: source.id,
    name: source.name,
    urlPattern: source.url_pattern,
  }));

/** The image library, or the reason why the site cannot accept images. */
export const siteImages = async (
  transport: AdminApiTransport,
): Promise<{ error: string | null; images: SiteImage[] }> => {
  try {
    const { images, storage_enabled } = await adminApiList(
      transport,
      ADMIN_API_RESOURCES.images,
    );
    if (storage_enabled === false) {
      return {
        error: "The site has no image storage. Images were skipped.",
        images: [],
      };
    }
    return { error: null, images };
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

export const siteListings = async (
  transport: AdminApiTransport,
): Promise<SiteListings> => {
  const listed = await adminApiList(transport, ADMIN_API_RESOURCES.listings);
  return {
    currency: listed.currency ?? null,
    listings: listed.listings.map(({ group_ids, id, name }) => ({
      groupIds: group_ids ?? [],
      id,
      name,
    })),
  };
};

/** The groups of every listing, keyed by listing id. */
export const listingGroups = async (
  transport: AdminApiTransport,
): Promise<ReadonlyMap<number, readonly number[]>> =>
  new Map(
    (await siteListings(transport)).listings.map((listing) => [
      listing.id,
      listing.groupIds,
    ]),
  );

const SourceLinksSchema = v.object({
  links: v.array(ExternalSourceLinkRowSchema),
});

/** One source's links, read through its custom route. */
export const siteLinks = async (
  transport: AdminApiTransport,
  sourceId: number,
): Promise<SiteLink[]> => {
  const raw = await adminApiCustomRoute(
    transport,
    ADMIN_API_RESOURCES["external-sources"],
    "links",
    sourceId,
  );
  const { links } = parseOrThrow(
    SourceLinksSchema,
    raw,
    () => new Error("The site's external link answer is invalid."),
  );
  return links.map((link) => ({
    externalId: link.external_id,
    linkId: link.link_id,
    linkType: link.link_type,
    sourceName: ETSY_SOURCE_NAME,
  }));
};

/** The Etsy links keyed by their external id. More than one link for one id
 *  is a conflict for the operator. */
export const sourceLinks = async (
  transport: AdminApiTransport,
  source: SiteSource | null,
): Promise<ReadonlyMap<string, SiteLink>> => {
  const links = source === null ? [] : await siteLinks(transport, source.id);
  return indexUnique(
    linksWithExternalId(links),
    (link) => link.externalId,
    (_previous, next) =>
      `The Etsy source holds more than one link for ${next.externalId}.`,
  );
};

/** The one Etsy source, or null. Several sources are an operator conflict. */
export const etsySourceOrNull = async (
  transport: AdminApiTransport,
): Promise<SiteSource | null> =>
  oneEtsySource(etsySourceMatches(await siteSources(transport)));

export const createEtsySource = async (
  transport: AdminApiTransport,
): Promise<SiteSource> => {
  const { source } = await adminApiWrite(
    transport,
    ADMIN_API_RESOURCES["external-sources"],
    "create",
    undefined,
    { name: ETSY_SOURCE_NAME, url_pattern: ETSY_URL_PATTERN },
  );
  return { id: source.id, name: source.name, urlPattern: source.url_pattern };
};

/** The Etsy listing links, or a refusal when the site has no Etsy source. */
export const etsyListingLinks = async (
  transport: AdminApiTransport,
): Promise<EtsyListingLink[]> => {
  const source = requiredEtsySource(await etsySourceOrNull(transport));
  return etsyListingLinksOf(await siteLinks(transport, source.id));
};

/** The handles a command uses: the network, its token, and the admin API. */
export type CommandDeps = {
  readonly fetch: typeof fetch;
  readonly token: string;
  readonly transport: AdminApiTransport;
};
