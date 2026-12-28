/**
 * `site_pages` table operations — user-created content pages.
 *
 * Cold-start efficiency is deliberate here. The public nav only needs narrow
 * columns (id, slug, name, sort_order, hidden) and must not decrypt large
 * `content` / `meta_*` blobs per request. The cached read
 * ({@link sitePages}.getAll) selects and decrypts only those five columns.
 * Full rows (with content and meta) load one at a time for `/page/:slug` or
 * admin edit views.
 */

import type { UnclaimedIndex } from "#db/blind-index-writes.ts";
import type { TxScope } from "#db/client.ts";
import { cachedReadPart, pageRows } from "#db/fill-together.ts";
import { defineOrderedCollection } from "#db/ordered-collection.ts";
import { records } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  freshSlugIndexWrites,
  rowBySlugIndex,
  unclaimedSiteSlugCondition,
} from "#db/slug-registry.ts";
import type { SluggedContentInput } from "#db/slugged-content-input.ts";
import type { SqlStatement } from "#db/sql.ts";
import { requestCachedRows } from "#db/table-cache.ts";
import type { Result } from "#shared/result.ts";
import type { SitePage } from "#types";

const orderedPages = from(tables.site_pages).sortedBy("sortOrder", "id");

/** A link picker needs no slug or page content. */
export const pageLinkRows = orderedPages.pick("id", "name");

const navRowsRead = orderedPages.pick(
  "hidden",
  "id",
  "name",
  "slug",
  "sortOrder",
);

// Request-scoped cache over those columns: computed once per request, and
// cleared on any write to site_pages.
export const sitePages = requestCachedRows(
  tables.site_pages,
  () => navRowsRead,
);

/** The nav rows as a page part the nav can batch with its other reads. */
export const sitePagesNavPart = () => cachedReadPart(navRowsRead, sitePages);

export const publicPageSlugsPart = () =>
  pageRows(
    orderedPages.where({ hidden: 0 }).pick("slug"),
    sitePages.needsPrimary,
  );

export const sitePageOrder = defineOrderedCollection({
  key: "id",
  table: "site_pages",
});

/** Which of `ids` name an existing page, returned as a statement. A caller
 * can ask inside its own write transaction so the answer holds for its next
 * writes. */
export const existingSitePageIdsStatement = (
  ids: readonly number[],
): SqlStatement => records.site_pages.byId(ids).pick("id");

/** One full page by blind-index slug lookup (the `/page/:slug` read). */
export const getSitePageBySlugIndex = rowBySlugIndex(tables.site_pages);

/** A create or update provides every editable column. The blind index is
 * computed HERE from the slug (never caller-supplied), so `slug` and
 * `slug_index` always move together. A drifted index breaks lookups and the
 * cross-table uniqueness check, which both key on `slug_index`. */
export type SitePageWriteInput = Required<SluggedContentInput> &
  Pick<SitePage, "hidden">;

/** The page's own unclaimed condition: every listing, group, and page slug
 * namespace, with this page's own row skipped on update. */
const unclaimedPageSlug: UnclaimedIndex = (slugIndex, id) =>
  unclaimedSiteSlugCondition(
    slugIndex,
    id === undefined ? undefined : { id, table: "site_pages" },
  );

const sitePageWrites = freshSlugIndexWrites(
  tables.site_pages,
  unclaimedPageSlug,
  (input: SitePageWriteInput) => ({ hidden: input.hidden }),
);

/** Create a page, appending it to the end of the root ordering. A new page is
 * always a root (no edges yet). Reading `sort_order` (max + 1) and inserting
 * the row share **one write transaction**. A mid-write failure rolls back with
 * no orphan row. Concurrent creates serialise on the write lock for distinct
 * orders. Equal orders make a reorder swap a no-op and block reordering. Slug
 * availability is part of the INSERT, so a concurrent owner returns `slugTaken`. */
export const createSitePage = (
  input: SitePageWriteInput,
  transaction?: TxScope,
): Promise<Result<SitePage, "slugTaken">> =>
  sitePageWrites.create(
    input,
    async (tx) => ({
      sortOrder: await sitePageOrder.next({ transaction: tx }),
    }),
    transaction,
  );

/** Update a page's editable fields (all but id/sort_order). The edit form
 * posts every field every time. The blind index recomputes from the slug here
 * so a renamed slug stays findable and reservable. */
export const updateSitePage = sitePageWrites.update;
