/**
 * The question record: its table, its one write rule, and its admin surface.
 * Its answers are the child surface the pages and the JSON API both address.
 */

import {
  ANSWER_LEVEL_RULES,
  DEFAULT_ANSWER_LEVEL,
  type Question,
  type QuestionWithAnswerTotals,
  requireQuestionDisplayType,
} from "#db/question-types.ts";
import { deleteQuestion } from "#db/questions/delete.ts";
import {
  allQuestionsWithAnswerTotalsPart,
  getQuestionWithAnswerTotalsOnPrimary,
  questionWithAnswerTotalsPart,
} from "#db/questions/queries.ts";
import { type QuestionInput, questionsOrder } from "#db/questions/tables.ts";
import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import { defineRecord, type RecordShapeOf } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { QUESTION_FIELDS } from "./fields.ts";

/** The one question rule: no display-type conversion that can orphan the
 *  stored answers. The answer level is set once, on create, and only for a
 *  free-text question. A free-text question stays free-text. A choice
 *  question switches only between radio and select. */
export const questionRule = (
  input: QuestionInput,
  stored: Question | null,
): Result<QuestionInput> => {
  if (stored === null) {
    // Only a free-text question can ask more than once for a booking.
    const answerLevel = input.answerLevel ?? DEFAULT_ANSWER_LEVEL;
    if (
      ANSWER_LEVEL_RULES[answerLevel].freeTextOnly &&
      input.displayType !== "free_text"
    ) {
      return errorResult(t("questions.answer_level.free_text_only"));
    }
    return okResult({ ...input, answerLevel });
  }
  if (
    input.answerLevel !== undefined &&
    input.answerLevel !== stored.answerLevel
  ) {
    return errorResult(t("questions.answer_level.locked"));
  }
  const displayType =
    stored.displayType === "free_text" || input.displayType === "free_text"
      ? stored.displayType
      : requireQuestionDisplayType(input.displayType);
  return okResult({ ...input, answerLevel: stored.answerLevel, displayType });
};

/* jscpd:ignore-start -- static data, not code */
export const questionRecord = defineRecord<
  RecordShapeOf<Question, QuestionInput, QuestionWithAnswerTotals>
>()({
  allPart: allQuestionsWithAnswerTotalsPart,
  api: ADMIN_API_RESOURCES.questions,
  fields: QUESTION_FIELDS,
  loadAfterWrite: getQuestionWithAnswerTotalsOnPrimary,
  logName: (input) => input.text,
  nameField: "text",
  nameLabel: "questions.name_label",
  nameOf: (question) => question.text,
  onDelete: (id) => deleteQuestion(id),
  onePart: questionWithAnswerTotalsPart,
  order: questionsOrder,
  rule: questionRule,
  saveLanding: "question",
  surface: "questions",
  table: tables.questions,
});
/* jscpd:ignore-end */
