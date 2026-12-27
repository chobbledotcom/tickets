import type {
  AdminApiExternalSource,
  AdminApiExternalSourceLink,
} from "#features/external-sources/api-schema.ts";
import {
  type AdminApiTransport,
  adminApiCustomRoute,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { ItemLinkOption } from "#shared/item-links/target.ts";

export type SiteSource = {
  readonly id: number;
  readonly name: string;
  readonly urlPattern: string;
};

const sourcesResource = ADMIN_API_RESOURCES["external-sources"];

/** Add a unique query value to every GET to avoid stale Bunny CDN reads. */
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

const toSiteSource = ({
  id,
  name,
  url_pattern: urlPattern,
}: AdminApiExternalSource): SiteSource => ({ id, name, urlPattern });

export const siteSources = async (
  transport: AdminApiTransport,
): Promise<SiteSource[]> =>
  (await adminApiList(transport, sourcesResource))["external-sources"].map(
    toSiteSource,
  );

export const createSource = async (
  transport: AdminApiTransport,
  name: string,
  urlPattern: string,
): Promise<SiteSource> => {
  const { source } = await adminApiWrite(
    transport,
    sourcesResource,
    "create",
    undefined,
    { name, url_pattern: urlPattern },
  );
  return toSiteSource(source);
};

const externalLinks = async (
  transport: AdminApiTransport,
  route: "links" | "linkSearch",
  sourceId?: number,
  query?: Readonly<Record<string, string>>,
): Promise<AdminApiExternalSourceLink[]> => {
  const { links } = await adminApiCustomRoute(
    transport,
    sourcesResource,
    route,
    sourceId,
    query,
  );
  return links;
};

export const sourceLinkRows = (
  transport: AdminApiTransport,
  sourceId: number,
): Promise<AdminApiExternalSourceLink[]> =>
  externalLinks(transport, "links", sourceId);

export const targetLinkRows = (
  transport: AdminApiTransport,
  type: AdminApiExternalSourceLink["link_type"],
  id: number,
): Promise<AdminApiExternalSourceLink[]> =>
  externalLinks(transport, "linkSearch", undefined, {
    link_id: String(id),
    link_type: type,
  });

/** The records an admin can link to a review, image, or other record. */
export const itemLinkOptions = async (
  transport: AdminApiTransport,
): Promise<readonly ItemLinkOption[]> =>
  (await adminApiList(transport, ADMIN_API_RESOURCES["item-links"]))[
    "item-links"
  ];
