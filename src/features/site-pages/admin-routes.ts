import { records } from "#db/record-table.ts";
import { defineAdminRoutes } from "#features/admin/route-tables.ts";

/**
 * Admin CRUD for user-created content Pages, under Site → Pages. Owner +
 * editor (declared on sitePages). The routes are hand-wired: create must
 * assign a root sort_order, and root reordering is bounded to roots. The
 * edit page carries an item manager the CRUD factory does not model. All the
 * tree logic (forest, eligibility, reorder neighbour) flows through the pure
 * `site-pages/core`. The read models live in `site-pages-data.ts`, and the
 * edit page itself is the shared tabbed entity page (Edit / Items / Images /
 * Actions) in `site-pages-page.ts`. This file owns the POST sub-actions and
 * route wiring.
 */

import { readPage } from "#db/fill-together.ts";
import { nonStandaloneChildIdsPart } from "#db/listing-parents.ts";
import { listingOfferFlagsPart } from "#db/listings/catalog.ts";
import { readExists } from "#db/read.ts";
import {
  contentPagePaths,
  contentRecordRoutes,
  contentSlugInput,
  saveContent,
} from "#features/admin/content-save.ts";
import {
  createEntityHandler,
  createIdEntityHandler,
  throughParent,
} from "#features/http/entity.ts";
import { errorRedirect } from "#features/http/response.ts";
import { formGuardAt } from "#features/http/route-gates.ts";
import { t } from "#i18n";
import { adminPattern } from "#shared/admin-surface/index.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists/lists.ts";
import { idRows, orderedListRoutes } from "#shared/ordered-lists/routes.ts";
import { SITE_PAGE_FIELDS } from "#shared/records/content-fields.ts";
import { listWith } from "#shared/rest/record-list.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import {
  isSitePageItemType,
  type SitePage,
  type SitePageItemType,
} from "#types";
import { loadPageList, offerableListing } from "./admin-data.ts";
import { sitePageEntityPage } from "./admin-page.ts";
import {
  adminSitePageDeletePage,
  adminSitePageNewPage,
  adminSitePagesListPage,
} from "./admin-templates.tsx";
import { eligibleChildPages } from "./core.ts";
import { sitePageOrder } from "./db.ts";
import { getSitePageEditForm, getSitePageForm } from "./form.ts";
import {
  addPageItem,
  getItemsForPage,
  removePageItem,
  sitePageItemOrder,
} from "./items-db.ts";
import { loadPageForest } from "./load.ts";
import { sitePageRecord } from "./record.ts";
import type { SitePageItemTarget } from "./target.ts";

// ─── Page CRUD ──────────────────────────────────────────────────

const LIST_PATH = adminPattern("sitePages");

const pageSlugInput = contentSlugInput(SITE_PAGE_FIELDS);

const pages = recordPages(sitePageRecord, {
  ...contentPagePaths(sitePageRecord),
  editForm: getSitePageEditForm(),
  form: getSitePageForm(),
  renderDelete: adminSitePageDeletePage,
  renderEditError: sitePageEntityPage.renderEditError,
  renderList: listWith(loadPageList, adminSitePagesListPage),
  renderNew: adminSitePageNewPage,
  toEditInput: pageSlugInput,
  toInput: pageSlugInput,
});

/** The Items and Images tabs live under the entity page. Their POST
 * sub-actions bounce back to the relevant tab, not the Edit form. */
const itemsPath = (id: number): string => `${LIST_PATH}/${id}/items`;

/** The flash, log line, and redirect target after one page item write. */
const itemSaved = (page: SitePage, flashKey: string, logMessage: string) => ({
  flashMessage: t(flashKey),
  logMessage,
  path: itemsPath(page.id),
});

const pageFormHandler = createIdEntityHandler<SitePage>(
  records.site_pages.find,
)(formGuardAt("sitePageItems"));

// ─── Root reorder ───────────────────────────────────────────────

const rootPageOrder = orderedListRoutes(ORDERED_LISTS.sitePage, {
  order: sitePageOrder,
  rows: async () => idRows((await loadPageForest()).forest.rootIds),
});

// ─── Item manager ───────────────────────────────────────────────

/** Does `(type, id)` name a target this page can contain? Existence for a
 * leaf. Full tree-eligibility (unparented, no cycle) for a page.
 * Duplicate-edge and single-parent/cycle races are settled authoritatively by
 * `addPageItem`, which reports a conflict rather than throwing. */
const isEligibleTarget = async (
  pageId: number,
  type: SitePageItemType,
  itemId: number,
): Promise<boolean> => {
  if (type === "listing") {
    // Mirror the picker: only an offerable listing can be added. Single-row
    // reads — a POST validation never decrypts or scans the whole catalog.
    const { childIds, flags } = await readPage({
      childIds: nonStandaloneChildIdsPart([itemId]),
      flags: listingOfferFlagsPart(itemId),
    });
    return flags !== undefined && offerableListing(itemId, flags, childIds);
  }
  if (type === "group") {
    // Single-row check: no name decryption, never the whole table.
    return readExists(records.groups.byId(itemId));
  }
  return eligibleChildPages((await loadPageForest()).forest, pageId).some(
    (p) => p.id === itemId,
  );
};

const handleAddItem = pageFormHandler(async (page, _session, form) => {
  const type = form.getString("itemType");
  const itemId = form.getOptionalInt("itemId");
  if (!isSitePageItemType(type) || itemId === null) {
    return errorRedirect(
      itemsPath(page.id),
      t("site.pages.error.invalid_item"),
    );
  }
  // Never trust the submitted select: re-check eligibility server-side, then
  // let addPageItem settle any concurrent-add conflict atomically. Either
  // failure answers with the same ineligible-error redirect, and addPageItem
  // does not run when the target is already ineligible.
  const eligible = await isEligibleTarget(page.id, type, itemId);
  if (!eligible) {
    return errorRedirect(itemsPath(page.id), t("site.pages.error.ineligible"));
  }
  return saveContent(
    async (transaction) =>
      (await addPageItem(page.id, type, itemId, transaction))
        ? page
        : errorRedirect(itemsPath(page.id), t("site.pages.error.ineligible")),
    () =>
      itemSaved(
        page,
        "site.pages.item_added",
        `Item added to page '${page.name}'`,
      ),
  );
});

type ItemRouteParams = { id: number; itemId: number; itemType: string };
type PageItem = { page: SitePage; ref: SitePageItemTarget };
const loadPageItem = ({ id, itemId, itemType }: ItemRouteParams) =>
  throughParent(records.site_pages.find(id), (page) =>
    isSitePageItemType(itemType)
      ? { page, ref: { id: itemId, kind: itemType } }
      : null,
  );
const pageItemHandler = createEntityHandler<ItemRouteParams, PageItem>(
  loadPageItem,
)(formGuardAt("sitePageItemRemove"));

const handleRemoveItem = pageItemHandler(async ({ page, ref }) =>
  saveContent(
    async (transaction) => {
      await removePageItem(page.id, ref.kind, ref.id, transaction);
      return page;
    },
    () =>
      itemSaved(
        page,
        "site.pages.item_removed",
        `Item removed from page '${page.name}'`,
      ),
  ),
);

const pageItemOrder = orderedListRoutes(ORDERED_LISTS.sitePageItem, {
  arrange: (items, pageId) =>
    sitePageItemOrder.arrange({
      keys: items.map((item) => [item.type, item.id] as const),
      scope: pageId,
    }),
  rows: async (pageId) =>
    (await getItemsForPage(pageId)).map((item) => ({
      id: item.itemId,
      type: item.itemType,
    })),
});

// ─── Routes ─────────────────────────────────────────────────────

export const adminHandlers = defineAdminRoutes({
  ...contentRecordRoutes(sitePageRecord, pages, sitePageEntityPage, {
    itemType: "page",
    load: records.site_pages.find,
    nameOf: (page) => page.name,
  }),
  "POST /admin/site/pages/:id/items": handleAddItem,
  ...pageItemOrder,
  "POST /admin/site/pages/:id/items/:itemType/:itemId/remove": handleRemoveItem,
  ...rootPageOrder,
});
