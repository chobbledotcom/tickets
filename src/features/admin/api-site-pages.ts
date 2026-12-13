/**
 * Admin JSON API routes for the site pages resource. The content pages
 * (site_pages rows) go through `recordApi` over `sitePageRecord`, with parent
 * hydration and a transactional parent-change side effect on update. The fixed
 * pages (home, contact, and terms) are settings-backed custom routes addressed
 * by name.
 */

import { logActivity } from "#db/activity-log.ts";
import type { TxScope } from "#db/client.ts";
import { readRows } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settings } from "#db/settings.ts";
import { getAllPageItems } from "#db/site-page-items.ts";
import { TransactionValidationError } from "#db/transaction.ts";
import { mapById } from "#fp";
import { t } from "#i18n";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  FIXED_PAGE_REFUSALS,
  type FixedPage,
  type FixedPageMethod,
  fixedPageRouteTable,
} from "#shared/admin-api-site-pages.ts";
import { refusalText } from "#shared/param-faults.ts";
import { sitePageRecord } from "#shared/records/site-pages.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import { recordApi, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { okResult } from "#shared/result.ts";
import { pageParentMapFromEdges } from "#shared/site-pages/core.ts";
import type { SitePage } from "#types";
import {
  planParentChange,
  toFixedPageContent,
  toListingsPageUpdate,
  toPageWrite,
} from "./api-site-pages-input.ts";

const ENTRY = ADMIN_API_RESOURCES["site-pages"];
const RESPONSE_KEY = "page";

/** The API's collection read: a client manages whole pages, so the list
 *  answers the full stored row. This is the resource's one whole-table read. */
const allPages = (): Promise<SitePage[]> =>
  readRows(from(tables.site_pages).sortedBy("sortOrder", "id").everyColumn());

/** The page-write audience: the roles the Site → Pages page declares, with
 *  API-key auth. The surface table is the one place the roles are written. */
const SITE_API = recordJsonPolicy(sitePageRecord.list);

/** The tx step a planned parent move runs inside the update's transaction:
 *  false is the lost race a concurrent move leaves behind. */
type ParentChange = (tx: TxScope) => Promise<boolean>;

/** Hydrate each page row with the parent page it nests under (or null at top
 *  level). One edge read covers the whole list. */
const hydrateParents = async (
  rows: readonly SitePage[],
): Promise<HydratedRows> => {
  const parents = pageParentMapFromEdges(await getAllPageItems());
  return mapById((page: SitePage) => ({
    parent: parents.get(page.id) ?? null,
  }))(rows);
};

// ─── Fixed pages (home, listings, contact, terms) ──────────────

/** The text that the fixed page's setting holds. */
const fixedPageText = (page: FixedPage): string => settings[page.setting];

const listingsPagePayload = () => ({
  content: settings.listingsIntroText,
  listing_mode: settings.listingMode,
  name: "listings" as const,
  ...(settings.features.categories
    ? { public_listings_mode: settings.publicListingsMode }
    : {}),
});

/** The fixed page as the API answers with it: only its name and its
 *  content (plus listing display modes on `listings`). */
const fixedPageResponse = (page: FixedPage, content: string): Response =>
  jsonResponse({
    [RESPONSE_KEY]:
      page.name === "listings"
        ? listingsPagePayload()
        : { content, name: page.name },
  });

/** A fixed-page route's body handler: the parsed JSON body in, the response
 *  out. */
type FixedPageBodyHandler = (
  body: Record<string, unknown>,
) => Promise<Response>;

/** A fixed-page route: authenticate the request under SITE_API, then run
 *  `handle` with the parsed JSON body. The fixed-page handlers share the
 *  auth and body wiring. */
const fixedPageRoute =
  (handle: FixedPageBodyHandler): RouteHandlerFn =>
  (request) =>
    withAuth(request, SITE_API, (_session, body) => handle(body));

/** GET /api/admin/site-pages/:name — read one fixed page. */
const handleFixedGet = (page: FixedPage): RouteHandlerFn =>
  fixedPageRoute(async () => fixedPageResponse(page, fixedPageText(page)));

/** PUT /api/admin/site-pages/:name — update one fixed page. `listings` saves
 *  intro content, listing mode, and (when Categories is on) category menu links
 *  in one write. The other fixed pages save their content only. */
const handleFixedUpdate = (page: FixedPage): RouteHandlerFn =>
  fixedPageRoute(async (body) => {
    if (page.name === "listings") {
      const parsed = toListingsPageUpdate(
        body,
        {
          content: settings.listingsIntroText,
          listingMode: settings.listingMode,
          publicListingsMode: settings.publicListingsMode,
        },
        settings.features.categories,
      );
      if (!parsed.ok) return apiErrorResponse(refusalText(parsed.error));
      await settings.update.listingsIntroText(parsed.value.content);
      await settings.update.listingMode(parsed.value.listingMode);
      if (settings.features.categories) {
        await settings.update.publicListingsMode(
          parsed.value.publicListingsMode,
        );
      }
      await logActivity(`${ENTRY.label} '${page.name}' updated`);
      return fixedPageResponse(page, parsed.value.content);
    }
    const content = toFixedPageContent(body, fixedPageText(page));
    if (!content.ok) return apiErrorResponse(content.error);
    await settings.update[page.setting](content.value);
    await logActivity(`${ENTRY.label} '${page.name}' updated`);
    return fixedPageResponse(page, content.value);
  });

/** POST and DELETE on a fixed page answer a refusal. */
const handleFixedRefusal = (
  method: keyof typeof FIXED_PAGE_REFUSALS,
): RouteHandlerFn =>
  fixedPageRoute(async () => apiErrorResponse(FIXED_PAGE_REFUSALS[method]));

/** The handler that each verb gives one fixed page. */
const FIXED_PAGE_HANDLERS: Record<
  FixedPageMethod,
  (page: FixedPage) => RouteHandlerFn
> = {
  DELETE: () => handleFixedRefusal("DELETE"),
  GET: handleFixedGet,
  POST: () => handleFixedRefusal("POST"),
  PUT: handleFixedUpdate,
};

const fixedPageHandlers = fixedPageRouteTable((page, method) =>
  FIXED_PAGE_HANDLERS[method](page),
);

// ─── Routes ─────────────────────────────────────────────────────

export const sitePageApiRoutes = recordApi(
  { ...sitePageRecord, getAll: allPages },
  {
    customHandlers: fixedPageHandlers,
    hydrate: hydrateParents,
    sideEffect: {
      persist: async (tx, _id, parentChange: ParentChange | null) => {
        if (parentChange !== null && !(await parentChange(tx))) {
          throw new TransactionValidationError(
            t("site.pages.error.ineligible"),
          );
        }
      },
      validate: ({ body, existing }) =>
        existing === null || body.parent === undefined
          ? okResult(null)
          : planParentChange(existing, body.parent),
    },
    stripKeys: ["slug_index"],
    toCreateInput: toPageWrite,
    toUpdateInput: toPageWrite,
  },
);
