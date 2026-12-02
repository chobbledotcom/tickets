// effects: pure
/** The review fields: the stored row, the write input, and the form derive
 *  from this one list. The record adds the length cap of the text, because
 *  the environment sets it. */

import type { FormField } from "#shared/rest/field-specs.ts";

/* jscpd:ignore-start -- a list of strings, not code */
export const REVIEW_FIELDS = [
  {
    autocomplete: "off",
    key: "name",
    kind: "name",
    label: "reviews.field.name",
  },
  { key: "rating", kind: "rating", label: "reviews.field.rating" },
  { key: "date", kind: "date", label: "reviews.field.date" },
  {
    hint: "reviews.field.text_hint",
    hintFirst: true,
    key: "text",
    kind: "sealedText",
    label: "reviews.field.text",
    markdown: true,
  },
  {
    hint: "reviews.field.url_hint",
    hintFirst: true,
    key: "url",
    kind: "optionalUrl",
    label: "reviews.field.url",
  },
] as const satisfies readonly FormField[];
/* jscpd:ignore-end */
