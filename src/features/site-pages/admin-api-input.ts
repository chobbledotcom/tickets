/**
 * The site-pages JSON API's input layer: the JSON body → page-write mapping
 * both the create and the update run. The parent plan sits here too, and the
 * update validates it first. The rules and messages match the Site → Pages
 * form.
 */

import type * as v from "valibot";
import type { TxScope } from "#db/client.ts";
import { t } from "#i18n";
import type { ListingMode } from "#shared/listing-mode.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import {
  apiFaultText,
  paramFault,
  type Refusal,
} from "#shared/param-faults.ts";
import type { PublicListingsMode } from "#shared/public-listings-mode.ts";
import {
  CONTENT_BODY_FIELD,
  SITE_PAGE_FIELDS,
} from "#shared/records/content-fields.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";
import { fieldsTooLongErrorOrNull } from "#shared/rest/field-caps.ts";
import { readOpenBody } from "#shared/rest/field-reads.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { normalizeSlug, validateSlug } from "#shared/slug.ts";
import type { SitePage } from "#types";
import {
  type CreateSitePageBodySchema,
  FixedPageBodySchema,
  ListingsPageBodySchema,
  UpdateSitePageBodySchema,
} from "./api-schema.ts";
import { wouldCreateCycle } from "./core.ts";
import type { SitePageWriteInput } from "./db.ts";
import {
  addPageItem,
  clearItemEdgesStatement,
  pageHasItem,
  removePageItem,
} from "./items-db.ts";
import { loadPageForest } from "./load.ts";
import { sitePageItemTargets } from "./target.ts";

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
): Result<SitePageWriteInput, Refusal> => {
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
): Result<SitePageWriteInput, Refusal> =>
  toPageWriteFor(write, null, write.slug);

export const toPageUpdate = (
  write: UpdateSitePageBody,
  existing: SitePage,
): Result<SitePageWriteInput, Refusal> =>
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
    return errorResult(
      apiFaultText(
        paramFault(
          "categories",
          "public_listings_mode",
          "needs categories turned on",
        ),
      ),
    );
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

/** A move to the top level removes the parent at save time. A move to a
 *  specific parent must not replace a concurrent move to another page. */
export const planParentChange = async (
  page: SitePage,
  raw: number | null,
): Promise<Result<(tx: TxScope) => Promise<boolean>>> => {
  const child = sitePageItemTargets.of("page")(page.id);
  if (raw === null) {
    return okResult(async (tx) => {
      await tx.execute(clearItemEdgesStatement(child));
      return true;
    });
  }
  const { forest } = await loadPageForest();
  const current = forest.parentByChild.get(page.id);
  if (current === raw) {
    // Keep the page in its original position if the parent still matches.
    return okResult((tx) => pageHasItem(tx, raw, child));
  }
  if (!forest.byId.has(raw) || wouldCreateCycle(forest, raw, page.id)) {
    return errorResult(t("site.pages.error.ineligible"));
  }
  return okResult(async (tx) => {
    if (current !== undefined) {
      await removePageItem(current, "page", page.id, tx);
    }
    return addPageItem(raw, "page", page.id, tx);
  });
};
