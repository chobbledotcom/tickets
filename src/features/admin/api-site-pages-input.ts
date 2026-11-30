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
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import {
  CreateSitePageBodySchema,
  FixedPageBodySchema,
  UpdateSitePageBodySchema,
} from "#shared/admin-api-site-pages.ts";
import { type CamelCased, camelCaseKeys } from "#shared/column-names.ts";
import type { Field } from "#shared/forms/field.ts";
import { tooLongErrorOrNull } from "#shared/forms/validation.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import {
  parseApiBody,
  parseEach,
  writeRequiredText,
} from "#shared/rest/crud-parsers.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { isReservedSlug, wouldCreateCycle } from "#shared/site-pages/core.ts";
import { loadPageForest } from "#shared/site-pages/load.ts";
import { normalizeSlug, validateSlug } from "#shared/slug.ts";
import type { SitePage, SitePageItem } from "#types";
import { sitePageEditForm } from "./site-pages-form.ts";

/** JSON body accepted by POST /api/admin/site-pages. A new page is always a
 *  root page, so the create body carries no parent. */
export type CreateSitePageBody = v.InferOutput<typeof CreateSitePageBodySchema>;

/** JSON body accepted by PUT /api/admin/site-pages/:pageId. `parent` names
 *  the page to nest under, or null to move the page to the top level. */
export type UpdateSitePageBody = v.InferOutput<typeof UpdateSitePageBodySchema>;

// DELETE /api/admin/site-pages/:pageId takes the shared DeleteBody the
// crud-parsers module exports.

/** The boxes of the page's edit form, by name. Each box's label and cap are
 *  the ones the form's own length refusal uses, so both doors answer with
 *  the same words. */
const PAGE_BOXES: ReadonlyMap<string, Field> = new Map(
  sitePageEditForm.fields.map((box) => [box.name, box]),
);

/** The text, or the length refusal of the edit form's box of that name. */
const withinCap = (
  boxName: (typeof sitePageEditForm.fields)[number]["name"],
  text: string,
): Result<string> => {
  const refusal = tooLongErrorOrNull(
    requiredMapValue(PAGE_BOXES, boxName),
    text,
  );
  return refusal === null ? okResult(text) : errorResult(refusal);
};

/** The page's text fields, in the order a write checks them. */
const TEXT_FIELDS = ["content", "metaDescription", "metaTitle"] as const;

type TextField = (typeof TEXT_FIELDS)[number];

/** One text field, cleaned the way its box cleans it. A Markdown box keeps
 *  the indentation of the text. A value past the cap of the box gets the
 *  length refusal of the form. */
const cleanedText = (value: string, key: TextField): Result<string> => {
  const box = requiredMapValue(PAGE_BOXES, key);
  const text = box.markdown === true ? markdownSource(value) : value.trim();
  return withinCap(key, text);
};

/** The slug: absent keeps the stored one. A supplied value normalises and
 *  validates through the same rule the form's slug field runs. The length
 *  rule comes next, then the reserved-word check that the form's handler
 *  runs. The write itself refuses a slug a listing, group, or page already
 *  owns. */
const optionalSlug = (body: UpdateSitePageBody, stored: string) => {
  const slug = normalizeSlug(body.slug ?? stored);
  const invalid = validateSlug(slug);
  if (invalid) return errorResult(invalid);
  const capped = withinCap("slug", slug);
  if (!capped.ok) return capped;
  if (isReservedSlug(slug)) {
    return errorResult(t("site.pages.error.reserved"));
  }
  return okResult(slug);
};

/** Each text field of one write, cleaned. A field that the body leaves out
 *  keeps the stored text, or is empty on a create. */
const pageText = (
  write: CamelCased<UpdateSitePageBody>,
  existing: SitePage | null,
): Result<Record<TextField, string>> => {
  const read = parseEach((key: TextField) => {
    const cleaned = cleanedText(write[key] ?? existing?.[key] ?? "", key);
    return cleaned.ok ? okResult([key, cleaned.value] as const) : cleaned;
  })(TEXT_FIELDS);
  // Each text field holds the text read for it.
  return read.ok
    ? okResult(Object.fromEntries(read.value) as Record<TextField, string>)
    : read;
};

/** The shared input mapping for a page create or update: the same fields,
 *  the same rules and the same messages on both surfaces. `existing` is null
 *  on a create, where every absent field takes the form's own default. */
export const toPageWrite = (
  body: Record<string, unknown>,
  existing: SitePage | null,
): Result<SitePageWriteInput> => {
  const parsed =
    existing === null
      ? parseApiBody(CreateSitePageBodySchema, body)
      : parseApiBody(UpdateSitePageBodySchema, body);
  if (!parsed.ok) return parsed;
  const write: UpdateSitePageBody = parsed.value;
  const named = writeRequiredText("name", write.name, existing?.name ?? null);
  if (!named.ok) return named;
  // These routes write through the page module rather than the record, so
  // they run the page's own name length rule here.
  const name = withinCap("name", named.value);
  if (!name.ok) return name;
  const slug = optionalSlug(write, existing?.slug ?? "");
  if (!slug.ok) return slug;
  const text = pageText(camelCaseKeys(write), existing);
  if (!text.ok) return text;
  return okResult({
    ...text.value,
    hidden: write.hidden ?? existing?.hidden ?? false,
    name: name.value,
    slug: slug.value,
  });
};

/** The content-page write fields a fixed page does not carry: every update
 *  body key outside the fixed-page body, in name order. A body that names
 *  one gets the field-named refusal. */
const FIXED_PAGE_BARRED_FIELDS = Object.keys(UpdateSitePageBodySchema.entries)
  .filter((key) => !(key in FixedPageBodySchema.entries))
  .sort();

/** The fixed page's content: the one writable field of a home, contact or
 *  terms page. A body naming any content-page field a fixed page does not
 *  carry is refused with the field-named message. A supplied content runs
 *  the shared text rule: trimmed, and a non-string is refused with the field
 *  message. A value past the form's textarea cap answers the form's length
 *  message. A silent body keeps the stored text unchanged. The stored text
 *  can exceed the cap, because the terms editor stores text with no length
 *  cap. The cap check runs on a supplied value only. */
export const toFixedPageContent = (
  body: Record<string, unknown>,
  stored: string,
): Result<string> => {
  for (const field of FIXED_PAGE_BARRED_FIELDS) {
    if (body[field] !== undefined) {
      return errorResult(`${field} cannot change on a fixed page`);
    }
  }
  const parsed = parseApiBody(FixedPageBodySchema, body);
  if (!parsed.ok) return parsed;
  return parsed.value.content === undefined
    ? okResult(stored)
    : cleanedText(parsed.value.content, "content");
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
  raw: unknown,
): Promise<Result<(tx: TxScope) => Promise<boolean>>> => {
  const currentEdge = (await getAllPageItems()).find(
    (item) => item.itemType === "page" && item.itemId === page.id,
  );
  if (raw === null) {
    return okResult(
      dropCurrentEdgeThen(page.id, currentEdge, async () => true),
    );
  }
  if (typeof raw !== "number" || !Number.isInteger(raw)) {
    return errorResult("parent must be a page id or null");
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
