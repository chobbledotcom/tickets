/** The site boundary of the Etsy listing importer.
 *
 *  Every call goes through the typed admin API client. The importer receives a
 *  small gateway, so its row logic has no HTTP or database code.
 */

import * as v from "valibot";
import {
  type AdminApiTransport,
  adminApiChildCreate,
  adminApiCustomRoute,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import type {
  CreateImageBodySchema,
  ImageItemSchema,
} from "#shared/admin-api-images.ts";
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
export type SiteSource = {
  readonly id: number;
  readonly name: string;
  readonly urlPattern: string;
};
export type SiteImage = {
  readonly id: number;
  readonly items: readonly v.InferOutput<typeof ImageItemSchema>[];
  readonly name: string;
};
export type SiteLink = {
  readonly externalId: string | null;
  readonly linkId: number;
  readonly linkType: string;
  readonly sourceName: string;
};

export type ImageUpload = v.InferOutput<typeof CreateImageBodySchema>;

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
  readonly listListings: () => Promise<SiteListing[]>;
  readonly listSources: () => Promise<SiteSource[]>;
  readonly lookupLinks: (externalId: string) => Promise<SiteLink[]>;
  readonly updateImageItems: (
    imageId: number,
    items: readonly v.InferOutput<typeof ImageItemSchema>[],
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

const LinkLookupSchema = v.object({
  links: v.array(
    v.object({
      external_id: v.nullable(v.string()),
      link_id: v.number(),
      link_type: v.string(),
      source_name: v.string(),
    }),
  ),
});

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
    listListings: async () => {
      const listed = await adminApiList(
        transport,
        ADMIN_API_RESOURCES.listings,
      );
      return listed.listings.map(listingRef);
    },
    listSources: async () => {
      const listed = await adminApiList(
        transport,
        ADMIN_API_RESOURCES["external-sources"],
      );
      return listed["external-sources"].map(sourceRef);
    },
    lookupLinks: async (externalId) => {
      const raw = await adminApiCustomRoute(
        transport,
        ADMIN_API_RESOURCES["external-sources"],
        "linkLookup",
        undefined,
        { external_id: externalId },
      );
      const parsed = v.safeParse(LinkLookupSchema, raw);
      if (!parsed.success) {
        throw new Error("The site's external link answer is invalid.");
      }
      return parsed.output.links.map((link) => ({
        externalId: link.external_id,
        linkId: link.link_id,
        linkType: link.link_type,
        sourceName: link.source_name,
      }));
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
