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
import { TransactionConflictError } from "#db/transaction-error.ts";
import { mapById } from "#fp";
import { t } from "#i18n";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  FIXED_PAGE_REFUSALS,
  type FixedPage,
  type FixedPageMethod,
  fixedPageRouteTable,
} from "#shared/admin-api-site-pages.ts";
import { sitePageRecord } from "#shared/records/site-pages.ts";
import type { HydratedRows } from "#shared/rest/crud-api-types.ts";
import { answerParsed, apiBodyRoute } from "#shared/rest/crud-parsers.ts";
import { recordApi, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { okResult } from "#shared/result.ts";
import { pageParentMapFromEdges } from "#shared/site-pages/core.ts";
import type { SitePage } from "#types";
import {
  type ListingsPageState,
  planParentChange,
  toFixedPageContent,
  toListingsPageUpdate,
  toPageCreate,
  toPageUpdate,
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

const fixedPageRoute = apiBodyRoute(SITE_API);

/** GET /api/admin/site-pages/:name — read one fixed page. */
const handleFixedGet = (page: FixedPage): RouteHandlerFn =>
  fixedPageRoute(async () => fixedPageResponse(page, fixedPageText(page)));

const saveListingsPage = async (update: ListingsPageState): Promise<void> => {
  await settings.update.listingsIntroText(update.content);
  await settings.update.listingMode(update.listingMode);
  if (settings.features.categories) {
    await settings.update.publicListingsMode(update.publicListingsMode);
  }
};

const fixedPageUpdated = async (page: FixedPage, content: string) => {
  await logActivity(`${ENTRY.label} '${page.name}' updated`);
  return fixedPageResponse(page, content);
};

/** PUT /api/admin/site-pages/:name — only the listings page has display modes. */
const handleFixedUpdate = (page: FixedPage): RouteHandlerFn =>
  fixedPageRoute((body) => {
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
      return answerParsed(parsed, async (update) => {
        await saveListingsPage(update);
        return fixedPageUpdated(page, update.content);
      });
    }
    const parsed = toFixedPageContent(body, fixedPageText(page));
    return answerParsed(parsed, async (content) => {
      await settings.update[page.setting](content);
      return fixedPageUpdated(page, content);
    });
  });

/** POST and DELETE on a fixed page answer a refusal. */
const handleFixedRefusal = (
  method: keyof typeof FIXED_PAGE_REFUSALS,
): RouteHandlerFn =>
  fixedPageRoute(async () =>
    apiErrorResponse(FIXED_PAGE_REFUSALS[method], 422),
  );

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
          throw new TransactionConflictError(t("site.pages.error.ineligible"));
        }
      },
      validate: ({ body, existing }) =>
        existing === null || body.parent === undefined
          ? okResult(null)
          : planParentChange(existing, body.parent),
    },
    stripKeys: ["slug_index"],
    toCreateInput: toPageCreate,
    toUpdateInput: toPageUpdate,
  },
);
