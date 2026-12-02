// effects: pure
/** The question fields: the stored row, the API bodies, and the JSON body
 *  read derive from this one list. The question text holds Markdown. The
 *  record adds the length cap of the text, because the environment sets it. */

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
    required: true,
  },
] as const satisfies FieldSpecs;
/* jscpd:ignore-end */
