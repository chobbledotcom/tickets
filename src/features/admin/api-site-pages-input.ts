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
  type CreateSitePageBodySchema,
  FixedPageBodySchema,
  ListingsPageBodySchema,
  UpdateSitePageBodySchema,
} from "#shared/admin-api-site-pages.ts";
import { type CamelCased, camelCaseKeys } from "#shared/column-names.ts";
import { cappedBoxText, type Field } from "#shared/forms/field.ts";
import { withinCaps } from "#shared/forms/text-cap.ts";
import type { ListingMode } from "#shared/listing-mode.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import type { PublicListingsMode } from "#shared/public-listings-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import { objectEntries } from "#shared/rest/api-body-fields.ts";
import { parseApiBody, writeRequiredText } from "#shared/rest/crud-parsers.ts";
import {
  errorResult,
  okResult,
  parseEach,
  type Result,
} from "#shared/result.ts";
import { wouldCreateCycle } from "#shared/site-pages/core.ts";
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
): Result<string> =>
  withinCaps(cappedBoxText(requiredMapValue(PAGE_BOXES, boxName), text), text);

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
 *  validates through the same rule the form's slug field runs, then its length
 *  cap. `sitePageRecord`'s rule enforces reserved slugs, and the write itself
 *  refuses a slug a listing, group, or page already owns. */
const optionalSlug = (body: UpdateSitePageBody, stored: string) => {
  const slug = normalizeSlug(body.slug ?? stored);
  const invalid = validateSlug(slug);
  if (invalid) return errorResult(invalid);
  return withinCap("slug", slug);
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
  write: CreateSitePageBody | UpdateSitePageBody,
  existing: SitePage | null,
): Result<SitePageWriteInput> => {
  const named = writeRequiredText("name", write.name, existing?.name ?? null);
  if (!named.ok) return named;
  // The site-page record declares no FieldSpecs list, so the page's own form
  // box cap runs here.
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
const sitePageUpdateEntries = requireValue(
  objectEntries(UpdateSitePageBodySchema),
  "UpdateSitePageBodySchema has no entries",
);
const fixedPageUpdateEntries = requireValue(
  objectEntries(FixedPageBodySchema),
  "FixedPageBodySchema has no entries",
);

const FIXED_PAGE_BARRED_FIELDS = Object.keys(sitePageUpdateEntries)
  .filter((key) => !(key in fixedPageUpdateEntries))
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
): Result<string> =>
  raw === undefined ? okResult(stored) : cleanedText(raw, "content");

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
 *  the shared text rule: trimmed, and a non-string is refused with the field
 *  message. A value past the form's textarea cap answers the form's length
 *  message. A silent body keeps the stored text unchanged. The stored text
 *  can exceed the cap, because the terms editor stores text with no length
 *  cap. The cap check runs on a supplied value only. */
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
