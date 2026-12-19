// effects: pure
/**
 * The site pages' wire shapes: one page row, the write bodies, and the fixed
 * pages with their routes. The resource table, every route, and the docs
 * read them from here.
 */

import * as v from "valibot";
import { resourceTableRow } from "#shared/admin-api-table-row.ts";
import { SITE_PAGE_FIELDS } from "#shared/records/content-fields.ts";
import { apiBodyPair, slugField } from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import type { StringAccessorName } from "#shared/settings/registry.ts";
import { choiceValues } from "#shared/settings/values.ts";

/* jscpd:ignore-start -- static data, not code */
/** The fixed pages: not site_pages rows, but the public pages whose settings
 *  hold their content (and, for listings, its display modes). A client reads
 *  and updates each one by its name. The docs list them in this order. */
export const FIXED_PAGES = [
  { destination: "sitePages", name: "home", setting: "homepageText" },
  { destination: "sitePages", name: "listings", setting: "listingsIntroText" },
  { destination: "sitePages", name: "contact", setting: "contactPageText" },
  { destination: "settingsTerms", name: "terms", setting: "terms" },
] as const satisfies readonly {
  destination: "sitePages" | "settingsTerms";
  name: string;
  setting: StringAccessorName;
}[];
/* jscpd:ignore-end */

export type FixedPage = (typeof FIXED_PAGES)[number];

/** The verbs each fixed page answers to, in the order the docs list them. A
 *  read and an update answer normally. A create and a delete refuse. */
const FIXED_PAGE_METHODS = ["GET", "PUT", "POST", "DELETE"] as const;

export type FixedPageMethod = (typeof FIXED_PAGE_METHODS)[number];

/** The refusal of each verb that a fixed page does not serve. The admin form
 *  has no create or delete for a fixed page either. */
export const FIXED_PAGE_REFUSALS = {
  DELETE: "fixed pages cannot be deleted",
  POST: "fixed pages cannot be created",
} as const;

/** The key of one fixed-page route: "home-get". */
type FixedPageRouteKey = `${FixedPage["name"]}-${Lowercase<FixedPageMethod>}`;

/** One value per fixed-page route, keyed the way the resource table declares
 *  the route. The resource table, the handlers, and the docs each build their
 *  own value. */
export const fixedPageRouteTable = <Value>(
  build: (page: FixedPage, method: FixedPageMethod) => Value,
): Record<FixedPageRouteKey, Value> =>
  // Each key is the page name and the verb its value was built from.
  Object.fromEntries(
    FIXED_PAGES.flatMap((page) =>
      FIXED_PAGE_METHODS.map((method) => [
        `${page.name}-${method.toLowerCase()}`,
        build(page, method),
      ]),
    ),
  ) as Record<FixedPageRouteKey, Value>;

/** The custom routes of the fixed pages. The literal name segment beats the
 *  content pages' `:pageId` route, which only matches digits. */
const FixedPageRefusalSchema = v.object({ error: v.string() });

const fixedPageRoutes = (
  pageResponse: v.GenericSchema,
  putBodyFor: (page: FixedPage) => v.GenericSchema,
) =>
  fixedPageRouteTable((page, method) => ({
    ...(method === "PUT" ? { bodySchema: putBodyFor(page) } : {}),
    destination: page.destination,
    method,
    responseSchema:
      method === "GET" || method === "PUT"
        ? pageResponse
        : FixedPageRefusalSchema,
    subpath: page.name,
  }));

const sitePageFields = {
  ...apiFieldsOf(SITE_PAGE_FIELDS),
  slug: slugField(),
};
const parentFieldSchema = v.nullable(
  v.pipe(
    v.number("parent must be a page id or null"),
    v.integer("parent must be a page id or null"),
  ),
);
const sitePageBodies = apiBodyPair(sitePageFields, {
  updateOnly: {
    parent: parentFieldSchema,
  },
});

/** The body a site-page update accepts: every writable field optional. */
export const UpdateSitePageBodySchema = sitePageBodies.update;

/** The body a fixed-page update accepts: the content, which a silent body
 *  leaves as stored. A fixed page has no other writable field. */
export const FixedPageBodySchema = apiBodyPair({
  content: sitePageFields.content,
}).update;

/** The body `PUT /api/admin/site-pages/listings` accepts: intro content,
 *  listing card mode, and (when Categories is on) category menu links. */
export const ListingsPageBodySchema = v.object({
  content: sitePageFields.content.update,
  listing_mode: v.optional(
    v.picklist(
      choiceValues(CONFIG_KEYS.LISTING_MODE),
      "listing_mode must be text or image",
    ),
  ),
  public_listings_mode: v.optional(
    v.picklist(
      choiceValues(CONFIG_KEYS.PUBLIC_LISTINGS_MODE),
      "public_listings_mode must be default, submenu, categories, or hidden",
    ),
  ),
});

/** The listings fixed-page update body when Categories is off. */
export const ListingsPageWithoutCategoriesBodySchema = v.omit(
  ListingsPageBodySchema,
  ["public_listings_mode"],
);

/** The body a site-page create accepts. A new page is always a root page, so
 *  the create body carries no parent. The server stores the form's defaults
 *  for a silent field (empty text, a visible page), so only the name and the
 *  slug are required. */
export const CreateSitePageBodySchema = sitePageBodies.create;

/** One site page as the admin API answers with it. A content page answers
 *  every field. A fixed page (home, listings, contact and terms — not
 *  site_pages rows) omits id, slug and parent. `parent` names the page a
 *  content page nests under, null at the top level. */
export const SitePageRowSchema = v.looseObject({
  ...sitePageBodies.update.entries,
  id: v.optional(v.number()),
  name: sitePageFields.name.update,
});

/** @unread-fields external-output: jsonResponse serialises the complete site-page row. */
export type AdminApiSitePage = v.InferOutput<typeof SitePageRowSchema>;

const sitePageTableRow = resourceTableRow(
  "Page",
  "site-pages",
  SitePageRowSchema,
);

/** Site pages resource entry in the admin API table. */
export const sitePagesApiResource = {
  createBodySchema: CreateSitePageBodySchema,
  custom: fixedPageRoutes(sitePageTableRow.singleSchema, (page) =>
    page.name === "listings" ? ListingsPageBodySchema : FixedPageBodySchema,
  ),
  ...sitePageTableRow,
  updateBodySchema: UpdateSitePageBodySchema,
} as const;
