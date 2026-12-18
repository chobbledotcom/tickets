/** The site side of the Etsy import: the source, link, image, and listing lookups. */

import * as v from "valibot";
import { uniqueMapBy } from "#scripts/fp.ts";
import {
  createSource,
  type SiteSource,
  siteSources,
  sourceLinkRows,
} from "#scripts/importers/site.ts";
import {
  AdminApiError,
  type AdminApiTransport,
  adminApiList,
  adminApiListWithSchema,
} from "#shared/admin-api-client.ts";
import type { ItemRefSchema } from "#shared/admin-api-item-links.ts";
import {
  ADMIN_API_RESOURCES,
  ListingRowSchema,
} from "#shared/admin-api-resources.ts";

type ItemRef = v.InferOutput<typeof ItemRefSchema>;

/** The source name and address pattern the importer owns. */
export const ETSY_SOURCE_NAME = "Etsy";
export const ETSY_URL_PATTERN = "https://www.etsy.com/listing/{external_id}";

export type SiteListing = {
  readonly groupIds: readonly number[];
  readonly id: number;
  readonly name: string;
};
/** One category on the site: its id, its name, and its parent. */
export type SiteCategory = {
  readonly id: number;
  readonly name: string;
  readonly parentId: number | null;
};
/** The site's listings and the one currency the site stores prices in. The
 *  currency is null on a site that does not answer with it. */
export type SiteListings = {
  readonly currency: string | null;
  readonly listings: readonly SiteListing[];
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
): Map<K, T> =>
  uniqueMapBy(items, keyOf, (_key, group) => {
    throw new Error(conflict(group[0]!, group[1]!));
  });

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

/** Only the listing fields this import reads. Older sites can omit currency or
 *  newer feature keys, so the read leaves viewer metadata unparsed. */
const SiteListingsSchema = v.looseObject({
  currency: v.optional(v.string()),
  listings: v.array(ListingRowSchema),
});

export const siteListings = async (
  transport: AdminApiTransport,
): Promise<SiteListings> => {
  const listed = await adminApiListWithSchema(
    transport,
    ADMIN_API_RESOURCES.listings,
    SiteListingsSchema,
  );
  return {
    currency: listed.currency ?? null,
    listings: listed.listings.map(({ group_ids, id, name }) => ({
      groupIds: group_ids ?? [],
      id,
      name,
    })),
  };
};

/** The category fields this import reads. A site can run older code that does
 *  not answer with the newer group links, so the read ignores them. */
const SiteCategoriesSchema = v.looseObject({
  categories: v.array(
    v.looseObject({
      id: v.number(),
      name: v.string(),
      parent_category_id: v.nullable(v.number()),
    }),
  ),
});

/** The site categories, or a refusal when their feature is off. */
export const siteCategories = async (
  transport: AdminApiTransport,
): Promise<SiteCategory[]> => {
  try {
    const { categories } = await adminApiListWithSchema(
      transport,
      ADMIN_API_RESOURCES.categories,
      SiteCategoriesSchema,
    );
    return categories.map(({ id, name, parent_category_id }) => ({
      id,
      name,
      parentId: parent_category_id,
    }));
  } catch (error) {
    if (error instanceof AdminApiError && error.status === 403) {
      throw new Error(
        "The Categories feature is off. Turn it on in Settings, then run the import again.",
      );
    }
    throw error;
  }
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

/** One source's links, read through its custom route. */
export const siteLinks = async (
  transport: AdminApiTransport,
  sourceId: number,
): Promise<SiteLink[]> =>
  (await sourceLinkRows(transport, sourceId)).map((link) => ({
    externalId: link.external_id,
    linkId: link.link_id,
    linkType: link.link_type,
    sourceName: ETSY_SOURCE_NAME,
  }));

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
): Promise<SiteSource> =>
  createSource(transport, ETSY_SOURCE_NAME, ETSY_URL_PATTERN);

/** The Etsy listing links, or a refusal when the site has no Etsy source. */
export const etsyListingLinks = async (
  transport: AdminApiTransport,
): Promise<EtsyListingLink[]> => {
  const source = requiredEtsySource(await etsySourceOrNull(transport));
  return etsyListingLinksOf(await siteLinks(transport, source.id));
};
