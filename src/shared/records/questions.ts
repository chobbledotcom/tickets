/**
 * The question record: its table, its one write rule, and its admin surface.
 * Its answers are the child surface the pages and the JSON API both address.
 */

import {
  type Question,
  type QuestionWithAnswers,
  requireQuestionDisplayType,
} from "#db/question-types.ts";
import { deleteQuestion } from "#db/questions/delete.ts";
import {
  getAllQuestionsWithAnswers,
  getQuestionWithAnswers,
  getQuestionWithAnswersOnPrimary,
} from "#db/questions/queries.ts";
import { type QuestionInput, questionsOrder } from "#db/questions/tables.ts";
import { tables } from "#db/select/tables.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { QUESTION_FIELDS } from "#shared/records/question-fields.ts";
import type { FieldSpecs } from "#shared/rest/field-specs.ts";
import { defineRecord, type RecordShapeOf } from "#shared/rest/record.ts";
import { okResult, type Result } from "#shared/result.ts";

/** The question fields, with the cap of the text's form box. The pure list
 *  cannot hold the cap, because the environment sets it. */
const CAPPED_QUESTION_FIELDS: FieldSpecs = QUESTION_FIELDS.map((field) =>
  field.key === "text" ? { ...field, max: MAX_TEXTAREA_LENGTH } : field,
);

/** The one question rule: no display-type conversion that can orphan the
 *  stored answers. A free-text question stays free-text. A choice question
 *  switches only between radio and select. */
export const questionRule = (
  input: QuestionInput,
  stored: Question | null,
): Result<QuestionInput> => {
  if (stored === null) return okResult(input);
  const displayType =
    stored.displayType === "free_text" || input.displayType === "free_text"
      ? stored.displayType
      : requireQuestionDisplayType(input.displayType);
  return okResult({ ...input, displayType });
};

export const questionRecord = defineRecord<
  RecordShapeOf<Question, QuestionInput, QuestionWithAnswers>
>()({
  activityName: "Question",
  api: ADMIN_API_RESOURCES.questions,
  fields: CAPPED_QUESTION_FIELDS,
  logName: (input) => input.text,
  nameField: "text",
  nameLabel: "questions.name_label",
  nameOf: (question) => question.text,
  onDelete: (id) => deleteQuestion(id),
  order: questionsOrder,
  reads: {
    all: getAllQuestionsWithAnswers,
    one: getQuestionWithAnswers,
    onePrimary: getQuestionWithAnswersOnPrimary,
  },
  rule: questionRule,
  saveLanding: "question",
  surface: "questions",
  table: tables.questions,
});
