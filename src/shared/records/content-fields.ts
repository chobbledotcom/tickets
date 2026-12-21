// effects: pure
/** The shared SEO and content fields for Site → Pages and Site → News. Each
 *  editor's form, record write caps, and (for site pages) API body schemas
 *  derive from these lists. */

import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { FormField } from "#shared/rest/field-specs.ts";

// Display limits rather than storage limits: search engines truncate titles
// past ~64 characters and descriptions past ~160.
const SEO_META_FIELDS = [
  {
    hint: "fields.meta_title_hint",
    key: "metaTitle",
    kind: "text",
    label: "fields.meta_title",
    maxLength: 64,
    required: false,
  },
  {
    hint: "fields.meta_description_hint",
    key: "metaDescription",
    kind: "text",
    label: "fields.meta_description",
    maxLength: 160,
    required: false,
  },
] as const satisfies readonly FormField[];

/** Shared Markdown body field. Fixed pages also check this cap directly. */
export const CONTENT_BODY_FIELD = {
  formattingHelp: true,
  key: "content",
  kind: "text",
  label: "fields.content",
  markdown: true,
  maxLength: MAX_TEXTAREA_LENGTH,
  required: false,
} as const satisfies FormField;

/** Shared SEO/content field list with a per-editor name label and extra field. */
const seoRecordFields = <const Extra extends FormField>(
  nameLabel: string,
  extra: Extra,
) =>
  [
    { key: "name", kind: "name", label: nameLabel, required: true },
    ...SEO_META_FIELDS,
    extra,
    CONTENT_BODY_FIELD,
  ] as const;

/** Site-page fields without `slug` (placed after `name` on create and edit). */
export const SITE_PAGE_FIELDS = seoRecordFields("site.pages.field.name", {
  hint: "site.pages.field.hidden_hint",
  key: "hidden",
  kind: "switch",
  label: "site.pages.field.hidden_label",
  legendLabel: "site.pages.field.hidden",
}) satisfies readonly FormField[];

/** All site-page fields including `slug`, for record write cap checks. */
export const SITE_PAGE_RECORD_FIELDS = [
  ...SITE_PAGE_FIELDS,
  { key: "slug", kind: "name", label: "common.slug" },
] as const satisfies readonly FormField[];

const MAX_SNIPPET = 500;

/** News-post fields (slug is auto-generated on create and added on edit). */
export const NEWS_FIELDS = seoRecordFields("news.field.name", {
  hint: "news.field.snippet_hint",
  key: "snippet",
  kind: "text",
  label: "news.field.snippet",
  maxLength: MAX_SNIPPET,
  multiline: true,
  required: false,
}) satisfies readonly FormField[];
