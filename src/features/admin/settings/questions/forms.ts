// effects: pure
/**
 * The two question/answer form definitions, in their own leaf module so the
 * route modules and the page template can all import them without a cycle.
 */

import {
  QUESTION_ANSWER_LEVELS,
  QUESTION_DISPLAY_TYPES,
  type QuestionDisplayType,
  questionDisplayTypeError,
} from "#db/question-types.ts";
import { t } from "#i18n";
import { defineFieldsForm, defineTextForm } from "#shared/forms/definition.ts";
import { requireChoiceOptions } from "#shared/forms/field.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { answerLevelLabel } from "#templates/admin/answer-level.ts";
import { formattingHint } from "#templates/components/formatting-hint.ts";

const DISPLAY_TYPE_LABELS: Record<QuestionDisplayType, string> = {
  free_text: "Free text",
  radio: "Radio buttons",
  select: "Select box",
};

const DISPLAY_TYPE_LABEL = "Display as";

export const questionDisplayField = {
  invalidMessage: questionDisplayTypeError,
  label: DISPLAY_TYPE_LABEL,
  name: "displayType",
  options: requireChoiceOptions(
    DISPLAY_TYPE_LABEL,
    QUESTION_DISPLAY_TYPES.map((value) => ({
      label: DISPLAY_TYPE_LABELS[value],
      value,
    })),
  ),
  required: true,
  type: "select",
} as const;

export const questionTextField = () =>
  ({
    hintHtml: `Shown to attendees above the answer field. ${formattingHint()}`,
    label: "Question text",
    markdown: true,
    maxlength: MAX_TEXTAREA_LENGTH,
    name: "text",
    placeholder: "e.g. What is your T-shirt size?",
    required: true,
    type: "textarea",
  }) as const;

export const getQuestionTextForm = defineFieldsForm(
  () =>
    [
      questionTextField(),
      questionDisplayField,
      {
        hintHtml: t("questions.answer_level.hint"),
        invalidMessage: t("questions.answer_level.invalid"),
        label: "Ask",
        name: "answerLevel",
        options: requireChoiceOptions(
          "Ask",
          QUESTION_ANSWER_LEVELS.map((value) => ({
            label: answerLevelLabel(value),
            value,
          })),
        ),
        type: "select",
      },
    ] as const,
);

export const answerTextForm = defineTextForm(
  "Answer text",
  "text",
  "e.g. Medium",
);
