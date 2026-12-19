/**
 * The site-pages resource's doc entries: the five standard content-page
 * endpoints plus the fixed pages (home, contact and terms) read and updated
 * by name. The paths come from the resource table, so the docs cannot
 * disagree with the server about them.
 */

import * as v from "valibot";
import type {
  CreateSitePageBody,
  UpdateSitePageBody,
} from "#routes/admin/api-site-pages-input.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  type AdminApiSitePage,
  FIXED_PAGE_REFUSALS,
  type FixedPage,
  FixedPageBodySchema,
  type FixedPageMethod,
  fixedPageRouteTable,
  ListingsPageBodySchema,
  ListingsPageWithoutCategoriesBodySchema,
} from "#shared/admin-api-site-pages.ts";
import { ownerOnlyAudience } from "#shared/admin-surface/definitions.ts";
import { jsonAccessFor } from "#shared/rest/record-surface.ts";
import { crudDocs, type EndpointDoc, json } from "./endpoint-doc.ts";
import { schemaRows } from "./field-docs.ts";

/** One content page exactly as the admin endpoints answer with it: the
 *  stored row plus the page it nests under (null at the top level). */
export const ADMIN_API_EXAMPLE_SITE_PAGE = {
  content: "Pack light. The hut takes cash only.",
  hidden: false,
  id: 3,
  meta_description: "Everything to know before the weekend",
  meta_title: "Plan your weekend",
  name: "Plan your weekend",
  parent: null,
  slug: "plan-your-weekend",
} satisfies AdminApiSitePage;

/** The create body: the example page without its server-owned id and its
 *  parent, which a create does not take. */
const {
  id: _id,
  parent: _parent,
  ...exampleFields
} = ADMIN_API_EXAMPLE_SITE_PAGE;

const CREATE_SITE_PAGE_BODY: CreateSitePageBody = exampleFields;

const UPDATE_SITE_PAGE_BODY: UpdateSitePageBody = {
  hidden: true,
};

/** The content a fixed-page read or update answers with. The home, contact,
 *  and terms pages share the shape: their name plus this body text. */
const FIXED_PAGE_CONTENT = "Welcome to the hut. The hill is open all year.";

/** The page that a fixed-page read and update answer with. */
const fixedPageAnswer = (
  page: FixedPage,
  categoriesEnabled: boolean,
  updated = false,
) => ({
  page:
    page.name === "listings"
      ? {
          content: FIXED_PAGE_CONTENT,
          listing_mode: updated ? "image" : "text",
          name: page.name,
          ...(categoriesEnabled
            ? { public_listings_mode: updated ? "submenu" : "default" }
            : {}),
        }
      : { content: FIXED_PAGE_CONTENT, name: page.name },
});

/** The words of one documented fixed-page route. */
type FixedPageDocParts = {
  description: string;
  request?: unknown;
  response: unknown;
};

/** The words of a verb that a fixed page refuses. `done` names what the
 *  verb asks for. */
const refusalDoc = (
  method: keyof typeof FIXED_PAGE_REFUSALS,
  done: string,
): FixedPageDocParts => ({
  description: `A fixed page cannot be ${done}`,
  response: { error: FIXED_PAGE_REFUSALS[method] },
});

/** The words that each verb gives one fixed page. */
const FIXED_PAGE_DOCS: Record<
  FixedPageMethod,
  (page: FixedPage, categoriesEnabled: boolean) => FixedPageDocParts
> = {
  DELETE: () => refusalDoc("DELETE", "deleted"),
  GET: (page, categoriesEnabled) => ({
    description: `Read the ${page.name} page`,
    response: fixedPageAnswer(page, categoriesEnabled),
  }),
  POST: () => refusalDoc("POST", "created"),
  PUT: (page, categoriesEnabled) => ({
    description:
      page.name === "listings"
        ? categoriesEnabled
          ? "Update the listings page intro, listing mode, and category menu links in one request"
          : "Update the listings page intro and listing mode in one request"
        : `Update the ${page.name} page's content`,
    request:
      page.name === "listings"
        ? {
            content: FIXED_PAGE_CONTENT,
            listing_mode: "image",
            ...(categoriesEnabled ? { public_listings_mode: "submenu" } : {}),
          }
        : { content: FIXED_PAGE_CONTENT },
    response: fixedPageAnswer(page, categoriesEnabled, true),
  }),
};

/** One documented fixed-page route. */
const fixedPageDoc =
  (categoriesEnabled: boolean) =>
  (page: FixedPage, method: FixedPageMethod): EndpointDoc => {
    const { description, request, response } = FIXED_PAGE_DOCS[method](
      page,
      categoriesEnabled,
    );
    const bodySchema =
      page.name === "listings"
        ? categoriesEnabled
          ? ListingsPageBodySchema
          : ListingsPageWithoutCategoriesBodySchema
        : FixedPageBodySchema;
    const route =
      ADMIN_API_RESOURCES["site-pages"].custom[
        `${page.name}-${method.toLowerCase()}` as keyof (typeof ADMIN_API_RESOURCES)["site-pages"]["custom"]
      ];
    if (request !== undefined) v.parse(bodySchema, request);
    v.parse(route.responseSchema, response);
    const { roles } = jsonAccessFor(page.destination);
    const callers = ownerOnlyAudience({ role: undefined, roles })
      ? "owner only"
      : "owners and editors";
    return {
      description: `${description} (${callers})`,
      method,
      path: `/api/admin/site-pages/${page.name}`,
      ...(request === undefined
        ? {}
        : { fields: schemaRows(bodySchema), request: json(request) }),
      response: json(response),
    };
  };

const CONTENT_PAGE_ENDPOINTS: EndpointDoc[] = crudDocs({
  createBody: CREATE_SITE_PAGE_BODY,
  desc: [
    "List all site pages with their parent page (owners and editors)",
    "Get a single site page by ID (owners and editors)",
    "Create a site page. The new page is a top-level page (owners and editors)",
    "Update a site page (all fields optional; parent takes a page id, or null to move the page to the top level)",
    "Delete a site page (owners and editors, requires name confirmation)",
  ],
  entry: ADMIN_API_RESOURCES["site-pages"],
  example: ADMIN_API_EXAMPLE_SITE_PAGE,
  updateBody: UPDATE_SITE_PAGE_BODY,
});

export const sitePageEndpoints = (
  categoriesEnabled: boolean,
): EndpointDoc[] => [
  ...CONTENT_PAGE_ENDPOINTS,
  ...Object.values(fixedPageRouteTable(fixedPageDoc(categoriesEnabled))),
];
