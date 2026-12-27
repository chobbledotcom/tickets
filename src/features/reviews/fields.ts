// effects: pure
/** The review fields: the stored row, the write input, the API bodies, and the
 *  form all derive from this one list. */

import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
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
    maxLength: MAX_TEXTAREA_LENGTH,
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
