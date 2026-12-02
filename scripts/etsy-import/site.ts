/** The site boundary of the Etsy listing importer.
 *
 *  Every call goes through the typed admin API client. The importer receives a
 *  small gateway, so its row logic has no HTTP or database code.
 */

import * as v from "valibot";
import { indexUnique } from "#scripts/etsy-import/unique.ts";
import {
  type AdminApiTransport,
  adminApiChildCreate,
  adminApiCustomRoute,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import type { CreateImageBodySchema } from "#shared/admin-api-images.ts";
import type { ItemRefSchema } from "#shared/admin-api-item-links.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";
import type {
  CreateListingBody,
  UpdateListingBody,
} from "#shared/records/listing-body.ts";

/** The source name and address pattern the importer owns. */
export const ETSY_SOURCE_NAME = "Etsy";
export const ETSY_URL_PATTERN = "https://www.etsy.com/listing/{external_id}";

export type SiteListing = { readonly id: number; readonly name: string };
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
  readonly items: readonly v.InferOutput<typeof ItemRefSchema>[];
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

/** The links that name an external id. */
export const linksWithExternalId = (
  links: readonly SiteLink[],
): (SiteLink & { externalId: string })[] =>
  links.filter(
    (link): link is SiteLink & { externalId: string } =>
      link.externalId !== null,
  );

/** The Etsy listing links, with one Etsy id per listing and one listing per
 *  Etsy id. A repeated key either way is an operator conflict. */
export const etsyListingLinksOf = (
  links: readonly SiteLink[],
): EtsyListingLink[] => {
  const listingLinks = linksWithExternalId(links).filter(
    (link) => link.linkType === "listing",
  );
  const byListing = indexUnique(
    listingLinks,
    (link) => link.linkId,
    (previous, next) =>
      `Etsy links ${previous.externalId} and ${next.externalId} both point at listing ${next.linkId}. Keep one.`,
  );
  indexUnique(
    listingLinks,
    (link) => link.externalId,
    (previous, next) =>
      `Etsy id ${next.externalId} points at listings ${previous.linkId} and ${next.linkId}. Keep one.`,
  );
  return [...byListing.values()].map((link) => ({
    etsyId: link.externalId,
    listingId: link.linkId,
  }));
};

export type ImageUpload = v.InferOutput<typeof CreateImageBodySchema>;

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

/** The site currency, or the operator's override. A site with neither is a
 *  configuration fault. */
export const resolveCurrency = (
  siteCurrency: string | null,
  override: string | null,
): string => {
  const currency = override ?? siteCurrency;
  if (currency === null) {
    throw new Error(
      "The site did not name its currency. Pass --currency to set it.",
    );
  }
  return currency;
};

export type SiteGateway = {
  readonly createImage: (body: ImageUpload) => Promise<number>;
  readonly createLink: (
    sourceId: number,
    listingId: number,
    externalId: string,
  ) => Promise<void>;
  readonly createListing: (body: CreateListingBody) => Promise<number>;
  readonly createSource: () => Promise<SiteSource>;
  readonly listImages: () => Promise<SiteImage[]>;
  readonly listLinks: (sourceId: number) => Promise<SiteLink[]>;
  readonly listListings: () => Promise<SiteListings>;
  readonly listSources: () => Promise<SiteSource[]>;
  readonly updateImageItems: (
    imageId: number,
    items: readonly v.InferOutput<typeof ItemRefSchema>[],
  ) => Promise<void>;
  readonly updateListing: (
    listingId: number,
    body: UpdateListingBody,
  ) => Promise<void>;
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

const SourceLinksSchema = v.object({
  links: v.array(
    v.object({
      external_id: v.nullable(v.string()),
      link_id: v.number(),
      link_type: v.string(),
    }),
  ),
});

/** The listings answer carries the site currency beside the rows. */
const SiteListingsSchema = v.object({ currency: v.optional(v.string()) });

const imageRef = (image: SiteImage): SiteImage => ({
  id: image.id,
  items: image.items,
  name: image.name,
});

const listingRef = (listing: SiteListing): SiteListing => ({
  id: listing.id,
  name: listing.name,
});

const sourceRef = (source: {
  id: number;
  name: string;
  url_pattern: string;
}): SiteSource => ({
  id: source.id,
  name: source.name,
  urlPattern: source.url_pattern,
});

/** The site API behind the importer. */
export const createSiteGateway = (
  transport: AdminApiTransport,
): SiteGateway => {
  const createResource = <Entry extends AdminApiResource>(
    entry: Entry,
    body: unknown,
  ) => adminApiWrite(transport, entry, "create", undefined, body as never);
  return {
    createImage: async (body) => {
      const created = await createResource(ADMIN_API_RESOURCES.images, body);
      return created.image.id;
    },
    createLink: async (sourceId, listingId, externalId) => {
      await adminApiChildCreate(
        transport,
        ADMIN_API_RESOURCES["external-sources"],
        "links",
        sourceId,
        { external_id: externalId, link_id: listingId, link_type: "listing" },
      );
    },
    createListing: async (body) => {
      const created = await createResource(ADMIN_API_RESOURCES.listings, body);
      return created.listing.id;
    },
    createSource: async () => {
      const created = await createResource(
        ADMIN_API_RESOURCES["external-sources"],
        { name: ETSY_SOURCE_NAME, url_pattern: ETSY_URL_PATTERN },
      );
      return sourceRef(created.source);
    },
    listImages: async () => {
      const listed = await adminApiList(transport, ADMIN_API_RESOURCES.images);
      return listed.images.map(imageRef);
    },
    listLinks: async (sourceId) => {
      const raw = await adminApiCustomRoute(
        transport,
        ADMIN_API_RESOURCES["external-sources"],
        "links",
        sourceId,
      );
      const parsed = v.safeParse(SourceLinksSchema, raw);
      if (!parsed.success) {
        throw new Error("The site's external link answer is invalid.");
      }
      return parsed.output.links.map((link) => ({
        externalId: link.external_id,
        linkId: link.link_id,
        linkType: link.link_type,
        sourceName: ETSY_SOURCE_NAME,
      }));
    },
    listListings: async () => {
      const listed = await adminApiList(
        transport,
        ADMIN_API_RESOURCES.listings,
      );
      const parsed = v.safeParse(SiteListingsSchema, listed);
      if (!parsed.success) {
        throw new Error("The site's listing answer has no currency.");
      }
      return {
        currency: parsed.output.currency ?? null,
        listings: listed.listings.map(listingRef),
      };
    },
    listSources: async () => {
      const listed = await adminApiList(
        transport,
        ADMIN_API_RESOURCES["external-sources"],
      );
      return listed["external-sources"].map(sourceRef);
    },
    updateImageItems: async (imageId, items) => {
      await adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.images,
        "update",
        imageId,
        { items: [...items] },
      );
    },
    updateListing: async (listingId, body) => {
      await adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.listings,
        "update",
        listingId,
        body,
      );
    },
  };
};
