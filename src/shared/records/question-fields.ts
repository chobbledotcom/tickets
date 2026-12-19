// effects: pure
/** The question fields: the stored row, the API bodies, the JSON body read,
 *  and the length cap all derive from this one list. */

import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { FieldSpecs } from "#shared/rest/field-specs.ts";

/* jscpd:ignore-start -- a list of strings, not code */
export const QUESTION_FIELDS = [
  { key: "answerLevel", kind: "questionAnswerLevel" },
  { key: "assignAll", kind: "switch" },
  { key: "displayType", kind: "questionDisplayType", required: true },
  {
    key: "text",
    kind: "sealedText",
    label: "questions.name_label",
    markdown: true,
    maxLength: MAX_TEXTAREA_LENGTH,
    required: true,
  },
] as const satisfies FieldSpecs;
/* jscpd:ignore-end */
