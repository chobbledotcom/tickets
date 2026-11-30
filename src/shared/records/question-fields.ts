// effects: pure
/** The question fields: the stored row, the API bodies, and the JSON body
 *  read derive from this one list. The question text holds Markdown. */

import type { FieldSpecs } from "#shared/rest/field-specs.ts";

/* jscpd:ignore-start -- a list of strings, not code */
export const QUESTION_FIELDS = [
  { key: "assignAll", kind: "switch" },
  { key: "displayType", kind: "questionDisplayType", required: true },
  { key: "text", kind: "sealedText", markdown: true, required: true },
] as const satisfies FieldSpecs;
/* jscpd:ignore-end */
