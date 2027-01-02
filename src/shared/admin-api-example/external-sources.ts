/** Example bodies for the external sources directory endpoints. */

import type {
  AdminApiCreateExternalLinkBody,
  AdminApiExternalSource,
  AdminApiExternalSourceLink,
} from "#features/external-sources/api-schema.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiCreateExternalSourceBody,
} from "#shared/admin-api/resources.ts";
import {
  childWriteDocs,
  crudDocs,
  customRouteDoc,
  type EndpointDoc,
} from "./endpoint-doc.ts";

/** One source as every answer shows it. */
export const ADMIN_API_EXAMPLE_EXTERNAL_SOURCE = {
  created: "2026-11-03T09:00:00.000Z",
  id: 1,
  name: "Stripe invoices",
  url_pattern: "https://dashboard.stripe.com/invoices/{external_id}",
} satisfies AdminApiExternalSource;

/** One link as every answer shows it. The address is filled from the source's
 *  pattern. */
export const ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK = {
  created: "2026-11-03T09:05:00.000Z",
  external_id: "in_3Nx8Yz",
  id: 1,
  link_id: 7,
  link_type: "attendee",
  source_id: 1,
  url: "https://dashboard.stripe.com/invoices/in_3Nx8Yz",
} satisfies AdminApiExternalSourceLink;

const CREATE_SOURCE_BODY = {
  name: "Shipping labels",
  url_pattern: "https://carrier.example/labels/{external_id}",
} satisfies AdminApiCreateExternalSourceBody;

const UPDATE_SOURCE_BODY = {
  name: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE.name,
  url_pattern: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE.url_pattern,
} satisfies Partial<AdminApiCreateExternalSourceBody>;

const CREATE_LINK_BODY = {
  external_id: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK.external_id,
  link_id: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK.link_id,
  link_type: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK.link_type,
} satisfies AdminApiCreateExternalLinkBody;

const UPDATE_LINK_BODY = {
  ...CREATE_LINK_BODY,
  external_id: "in_4Qb2Lm",
} satisfies AdminApiCreateExternalLinkBody;

const EXTERNAL_SOURCES_RESOURCE = ADMIN_API_RESOURCES["external-sources"];
const externalCustomDoc = customRouteDoc(EXTERNAL_SOURCES_RESOURCE.path);

/** One link as a cross-source answer shows it: the row and its source's name. */
const SOURCE_LINK_ANSWER = {
  links: [
    {
      ...ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK,
      source_name: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE.name,
    },
  ],
};

export const EXTERNAL_SOURCE_ENDPOINTS: EndpointDoc[] = [
  ...crudDocs({
    createBody: CREATE_SOURCE_BODY,
    desc: [
      "List every external source with its URL pattern",
      "Get one external source by ID",
      "Create an external source",
      "Update an external source (all fields optional)",
      "Delete an external source and its links (requires name confirmation)",
    ],
    entry: EXTERNAL_SOURCES_RESOURCE,
    example: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE,
    updateBody: UPDATE_SOURCE_BODY,
  }),
  externalCustomDoc(
    EXTERNAL_SOURCES_RESOURCE.custom.linkLookup,
    "Find the record one external id names, in every source that holds it. Nothing is decrypted to search: the id is hashed once per source and matched by index.",
    SOURCE_LINK_ANSWER,
  ),
  externalCustomDoc(
    EXTERNAL_SOURCES_RESOURCE.custom.linkSearch,
    "List every source's links that name one record. Both link_type and link_id are required. Each link names the source that holds it.",
    SOURCE_LINK_ANSWER,
  ),
  externalCustomDoc(
    EXTERNAL_SOURCES_RESOURCE.custom.links,
    "List one source's links. Add ?external_id= to find the links that hold that external id, or ?link_type= and ?link_id= to find the links of one record. The external id is found through its blind index, so nothing is decrypted to search.",
    { links: [ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK] },
  ),
  ...childWriteDocs([EXTERNAL_SOURCES_RESOURCE, "links"], {
    createBody: CREATE_LINK_BODY,
    created: { link: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK },
    deleteBody: {
      confirm_identifier: ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK.external_id,
    },
    desc: [
      "Link one record to its id at a source. link_type is attendee, listing, group, or review. Leave external_id out when the other system has not named the record yet. The record must exist. One source holds one external id for one record: a second link with that external id answers 409 and names the record that holds it. Set exclusive_target to true to refuse a record that already has an external id at a source of the same name.",
      "Change one link. The body carries the record and its external id. Use exclusive_target only on create.",
      "Delete one link (requires the link reference confirmation: its external id, or the record it names when the id is absent)",
    ],
    updateBody: UPDATE_LINK_BODY,
    updated: {
      link: {
        ...ADMIN_API_EXAMPLE_EXTERNAL_SOURCE_LINK,
        external_id: UPDATE_LINK_BODY.external_id,
      },
    },
  }),
];
