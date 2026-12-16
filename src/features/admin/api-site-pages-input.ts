/**
 * The site-pages JSON API's input layer: the JSON body → page-write mapping
 * both the create and the update run. The parent plan sits here too, and the
 * update validates it first. The rules and messages match the Site → Pages
 * form.
 */

import type * as v from "valibot";
import type { TxScope } from "#db/client.ts";
import {
  addPageItem,
  getAllPageItems,
  removePageItem,
} from "#db/site-page-items.ts";
import type { SitePageWriteInput } from "#db/site-pages.ts";
import { t } from "#i18n";
import {
  type CreateSitePageBodySchema,
  FixedPageBodySchema,
  ListingsPageBodySchema,
  UpdateSitePageBodySchema,
} from "#shared/admin-api-site-pages.ts";
import type { ListingMode } from "#shared/listing-mode.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import type { PublicListingsMode } from "#shared/public-listings-mode.ts";
import {
  CONTENT_BODY_FIELD,
  SITE_PAGE_FIELDS,
} from "#shared/records/content-fields.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";
import { fieldsTooLongErrorOrNull } from "#shared/rest/field-caps.ts";
import { readOpenBody } from "#shared/rest/field-reads.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { wouldCreateCycle } from "#shared/site-pages/core.ts";
import { loadPageForest } from "#shared/site-pages/load.ts";
import { normalizeSlug, validateSlug } from "#shared/slug.ts";
import type { SitePage, SitePageItem } from "#types";

/** JSON body accepted by POST /api/admin/site-pages. A new page is always a
 *  root page, so the create body carries no parent. */
export type CreateSitePageBody = v.InferOutput<typeof CreateSitePageBodySchema>;

/** JSON body accepted by PUT /api/admin/site-pages/:pageId. `parent` names
 *  the page to nest under, or null to move the page to the top level. */
export type UpdateSitePageBody = v.InferOutput<typeof UpdateSitePageBodySchema>;

// DELETE /api/admin/site-pages/:pageId takes the shared DeleteBody the
// crud-parsers module exports.

/** Map one create or update body through SITE_PAGE_FIELDS and the slug rule.
 *  `sitePageRecord` runs the length caps for every declared field before write. */
const toPageWriteFor = (
  write: CreateSitePageBody | UpdateSitePageBody,
  existing: SitePage | null,
  rawSlug: string,
): Result<SitePageWriteInput> => {
  const read = readOpenBody(SITE_PAGE_FIELDS, write, existing);
  if (!read.ok) return read;
  const slug = normalizeSlug(rawSlug);
  const invalid = validateSlug(slug);
  if (invalid) return errorResult(invalid);
  return okResult({
    ...read.value,
    metaDescription: read.value.metaDescription.trim(),
    metaTitle: read.value.metaTitle.trim(),
    slug,
  });
};

export const toPageCreate = (
  write: CreateSitePageBody,
): Result<SitePageWriteInput> => toPageWriteFor(write, null, write.slug);

export const toPageUpdate = (
  write: UpdateSitePageBody,
  existing: SitePage,
): Result<SitePageWriteInput> =>
  toPageWriteFor(write, existing, write.slug ?? existing.slug);

/** The content-page write fields a fixed page does not carry: every update
 *  body key outside the fixed-page body, in name order. A body that names
 *  one gets the field-named refusal. */
const FIXED_PAGE_BARRED_FIELDS = Object.keys(UpdateSitePageBodySchema.entries)
  .filter((key) => !(key in FixedPageBodySchema.entries))
  .toSorted();

const barredFieldError = (body: Record<string, unknown>): string | null => {
  for (const field of FIXED_PAGE_BARRED_FIELDS) {
    if (body[field] !== undefined) {
      return `${field} cannot change on a fixed page`;
    }
  }
  return null;
};

const optionalContent = (
  raw: string | undefined,
  stored: string,
): Result<string> => {
  if (raw === undefined) return okResult(stored);
  const content = markdownSource(raw);
  const tooLong = fieldsTooLongErrorOrNull([CONTENT_BODY_FIELD], { content });
  return tooLong === null ? okResult(content) : errorResult(tooLong);
};

const parseFixedPage = <
  T extends v.GenericSchema<unknown, { content?: string | undefined }>,
>(
  schema: T,
  body: Record<string, unknown>,
  storedContent: string,
): Result<Omit<v.InferOutput<T>, "content"> & { content: string }> => {
  const barred = barredFieldError(body);
  if (barred !== null) return errorResult(barred);
  const parsed = parseApiBody(schema, body);
  if (!parsed.ok) return parsed;
  const content = optionalContent(parsed.value.content, storedContent);
  return content.ok
    ? okResult({ ...parsed.value, content: content.value })
    : content;
};

/** The fixed page's content: the one writable field of a home, contact or
 *  terms page. A body naming any content-page field a fixed page does not
 *  carry is refused with the field-named message. A supplied content runs
 *  the Markdown cleaner (keeping code-block indentation), and a non-string
 *  is refused with the field message. A value past the form's textarea cap
 *  answers the form's length message. A silent body keeps the stored text
 *  unchanged. The stored text can exceed the cap, because the terms editor
 *  stores text with no length cap. The cap check runs on a supplied value
 *  only. */
export const toFixedPageContent = (
  body: Record<string, unknown>,
  stored: string,
): Result<string> => {
  const parsed = parseFixedPage(FixedPageBodySchema, body, stored);
  return parsed.ok ? okResult(parsed.value.content) : parsed;
};

export type ListingsPageState = {
  content: string;
  listingMode: ListingMode;
  publicListingsMode: PublicListingsMode;
};

/** Parse one unified update for `PUT /api/admin/site-pages/listings`. Every
 *  field is optional and keeps its stored value when omitted. */
export const toListingsPageUpdate = (
  body: Record<string, unknown>,
  stored: ListingsPageState,
  categoriesEnabled: boolean,
): Result<ListingsPageState> => {
  if (!categoriesEnabled && body.public_listings_mode !== undefined) {
    return errorResult("public_listings_mode needs categories turned on");
  }
  const parsed = parseFixedPage(ListingsPageBodySchema, body, stored.content);
  if (!parsed.ok) return parsed;
  return okResult({
    content: parsed.value.content,
    listingMode: parsed.value.listing_mode ?? stored.listingMode,
    publicListingsMode:
      parsed.value.public_listings_mode ?? stored.publicListingsMode,
  });
};

/** The tx step both parent writes share: drop the page's current parent
 *  edge, if it has one, then run the next step. */
const dropCurrentEdgeThen =
  (
    pageId: number,
    edge: SitePageItem | undefined,
    next: (tx: TxScope) => Promise<boolean>,
  ) =>
  async (tx: TxScope): Promise<boolean> => {
    if (edge) await removePageItem(edge.pageId, "page", pageId, tx);
    return next(tx);
  };

/** The parent change one update body asks for. `null` removes the current
 *  parent edge, so the page sits at the top level again. A page id moves the
 *  page under that page. A body that sends the page's own current parent
 *  writes nothing. The target must be a page, and must not be the page
 *  itself or one of its own descendants. The page keeps its subtree when it
 *  moves, so a move under a descendant closes a loop. The atomic re-check
 *  runs inside the write transaction (addPageItem), so a concurrent add
 *  cannot slip past. */
export const planParentChange = async (
  page: SitePage,
  raw: number | null,
): Promise<Result<(tx: TxScope) => Promise<boolean>>> => {
  const currentEdge = (await getAllPageItems()).find(
    (item) => item.itemType === "page" && item.itemId === page.id,
  );
  if (raw === null) {
    return okResult(
      dropCurrentEdgeThen(page.id, currentEdge, async () => true),
    );
  }
  const { forest } = await loadPageForest();
  if (forest.parentByChild.get(page.id) === raw) {
    // The page already sits under this parent: nothing to write.
    return okResult(async () => true);
  }
  if (!forest.byId.has(raw) || wouldCreateCycle(forest, raw, page.id)) {
    return errorResult(t("site.pages.error.ineligible"));
  }
  // A move replaces the current parent edge in the same transaction, so the
  // single-parent re-check in addPageItem sees the edge gone.
  return okResult(
    dropCurrentEdgeThen(page.id, currentEdge, (tx) =>
      addPageItem(raw, "page", page.id, tx),
    ),
  );
};
